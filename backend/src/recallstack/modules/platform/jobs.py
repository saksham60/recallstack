"""Verified job discovery and a private, event-based application tracker."""

from datetime import UTC, datetime
from typing import Annotated, Literal
from urllib.parse import urlsplit
from uuid import UUID

from fastapi import APIRouter, Query
from pydantic import AwareDatetime, Field

from .store import Input, Personal, Row, Store, encode, error

router = APIRouter(tags=["Jobs"])
Mode = Literal["remote", "hybrid", "onsite"]


def safe_link(url: str, hosts: list[str]) -> bool:
    try:
        target = urlsplit(url)
        return (
            target.scheme == "https"
            and target.hostname in hosts
            and target.port in (443, None)
            and not target.username
            and not target.password
            and "\\" not in url
            and not any(c.isspace() or ord(c) < 32 for c in url)
        )
    except ValueError:
        return False


class Filters(Input):
    q: str = Field("", max_length=120)
    location: str = Field("", max_length=120)
    country: str = Field("", pattern=r"^(?:[A-Z]{2})?$")
    mode: Mode | None = None
    level: str = Field("", max_length=80)


class SavedSearch(Input):
    name: str = Field(min_length=1, max_length=150)
    filters: Filters
    alerts_enabled: bool = False


class Update(Input):
    event_key: UUID
    event_type: Literal["applied_self_reported", "interview", "offer", "declined", "withdrawn"]
    occurred_at: AwareDatetime | None = None
    note: str | None = Field(None, max_length=1000)


class Open(Input):
    event_key: UUID
    resume_id: UUID | None = None


OPEN_SQL = """ j.status='open' AND s.enabled AND s.permission_status='approved'
    AND j.last_verified_at >= now()-interval '72 hours' """
FROM_SQL = """ FROM job_postings j JOIN job_sources s ON s.id=j.source_id
    JOIN employers e ON e.id=s.employer_id """
FILTER_SQL = """ AND (:q='' OR strpos(lower(j.title||' '||e.name||' '||j.description),lower(:q))>0)
    AND (:location='' OR strpos(lower(j.location_text),lower(:location))>0)
    AND (:country='' OR :country=ANY(j.eligible_countries))
    AND (:mode='' OR j.work_mode=:mode) AND (:level='' OR lower(j.seniority)=lower(:level)) """
COLUMNS = """SELECT j.id,j.title,j.location_text,j.work_mode,j.seniority,j.eligible_countries,
    j.source_published_at,j.last_verified_at,e.name AS employer,
    EXISTS(SELECT FROM saved_jobs sj WHERE sj.job_id=j.id AND sj.profile_id=:actor) AS saved """
LIST = (
    COLUMNS  # noqa: S608 - fixed fragments, bound parameters only
    + """, ("""
    + OPEN_SQL
    + """) AS available """
    + FROM_SQL
    + """
    WHERE ((:saved AND EXISTS(SELECT FROM saved_jobs b WHERE b.job_id=j.id
           AND b.profile_id=:actor)) OR (NOT :saved AND """
    + OPEN_SQL
    + """))"""
    + FILTER_SQL
    + """
    ORDER BY EXISTS(SELECT FROM career_preferences c,unnest(c.target_roles) r
        WHERE c.profile_id=:actor AND c.personalization_enabled
          AND strpos(lower(j.title),lower(r))>0) DESC,
        coalesce(j.source_published_at,j.first_seen_at) DESC,j.id LIMIT :lim OFFSET :start"""
)
DETAIL = (
    COLUMNS
    + """,j.description,j.source_url,s.attribution_url,j.application_url,
    s.allowed_hosts """
    + FROM_SQL
    + " WHERE j.id=:id AND "
    + OPEN_SQL
)


async def listing(
    db: Store, filters: Filters, limit: int = 20, offset: int = 0, saved: bool = False
) -> list[Row]:
    return await db.rows(
        LIST,
        **{**filters.model_dump(), "mode": filters.mode or ""},
        saved=saved,
        lim=limit,
        start=offset,
    )


@router.get("/jobs")
async def jobs(
    db: Personal,
    q: Annotated[str, Query(max_length=120)] = "",
    location: Annotated[str, Query(max_length=120)] = "",
    mode: Mode | None = None,
    country: Annotated[str, Query(pattern=r"^(?:[A-Z]{2})?$")] = "",
    level: Annotated[str, Query(max_length=80)] = "",
    saved: bool = False,
    offset: Annotated[int, Query(ge=0, le=10000)] = 0,
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
) -> Row:
    results = await listing(
        db,
        Filters(q=q, location=location, mode=mode, country=country, level=level),
        limit + 1,
        offset,
        saved,
    )
    return {
        "items": results[:limit],
        "nextOffset": offset + limit if len(results) > limit else None,
    }


async def detail(db: Store, job_id: UUID) -> Row:
    item = await db.one(DETAIL, id=job_id)
    hosts = item.pop("allowedHosts")
    item["canApply"] = safe_link(item.pop("applicationUrl"), hosts)
    if not safe_link(item["sourceUrl"], hosts):
        item["sourceUrl"] = None
    item["skills"] = await db.rows(
        """SELECT t.id,t.name,t.slug,k.requirement,
        CASE WHEN d.slug='reasonai-labs' THEN t.slug END AS exercise,
        CASE WHEN c.personalization_enabled THEN
          CASE WHEN EXISTS(SELECT FROM skill_evidence v WHERE v.profile_id=:actor
            AND v.topic_id=t.id AND v.evidence_kind IN ('verified_execution','design_review',
            'interview')) THEN 'demonstrated'
          WHEN EXISTS(SELECT FROM skill_evidence v WHERE v.profile_id=:actor
            AND v.topic_id=t.id AND v.evidence_kind='practice') THEN 'practised'
          WHEN EXISTS(SELECT FROM jsonb_array_elements_text(coalesce(nullif(
          c.details->'skills','null'::jsonb),'[]'::jsonb)) x WHERE lower(x)=lower(t.name))
          THEN 'self_reported' ELSE 'not_yet_demonstrated' END END AS evidence
        FROM job_skills k JOIN public.topics t ON t.id=k.topic_id
        JOIN public.domains d ON d.id=t.domain_id AND d.is_active
        LEFT JOIN career_preferences c ON c.profile_id=:actor WHERE k.job_id=:id
        ORDER BY k.requirement='required' DESC,t.name""",
        id=job_id,
    )
    return item


@router.get("/jobs/{job_id}")
async def job(db: Personal, job_id: UUID) -> Row:
    return await detail(db, job_id)


@router.put("/me/saved-jobs/{job_id}", status_code=204)
async def save(db: Personal, job_id: UUID) -> None:
    await db.one(DETAIL, id=job_id)
    await db.rows(
        """INSERT INTO saved_jobs(profile_id,job_id) VALUES (:actor,:id)
        ON CONFLICT DO NOTHING""",
        id=job_id,
    )


@router.delete("/me/saved-jobs/{job_id}", status_code=204)
async def unsave(db: Personal, job_id: UUID) -> None:
    await db.rows("DELETE FROM saved_jobs WHERE profile_id=:actor AND job_id=:id", id=job_id)


@router.get("/me/saved-searches")
async def searches(db: Personal) -> list[Row]:
    return await db.rows("""SELECT id,name,filters,alerts_enabled FROM saved_searches
        WHERE profile_id=:actor ORDER BY created_at DESC""")


@router.put("/me/saved-searches/{search_id}")
async def set_search(db: Personal, search_id: UUID, payload: SavedSearch) -> Row:
    return await db.one(
        """INSERT INTO saved_searches(id,profile_id,name,filters,alerts_enabled)
        VALUES (:id,:actor,:name,CAST(:filters AS jsonb),:alerts)
        ON CONFLICT (id) DO UPDATE SET name=excluded.name,filters=excluded.filters,
        alerts_enabled=excluded.alerts_enabled WHERE saved_searches.profile_id=:actor
        RETURNING id,name,filters,alerts_enabled""",
        id=search_id,
        name=payload.name,
        filters=encode(payload.filters),
        alerts=payload.alerts_enabled,
    )


@router.delete("/me/saved-searches/{search_id}", status_code=204)
async def remove_search(db: Personal, search_id: UUID) -> None:
    await db.rows("DELETE FROM saved_searches WHERE profile_id=:actor AND id=:id", id=search_id)


@router.post("/jobs/{job_id}/open")
async def open_employer(db: Personal, job_id: UUID, payload: Open) -> Row:
    await db.lock(str(job_id))
    item = await db.one(DETAIL, id=job_id)
    if not safe_link(item["applicationUrl"], item["allowedHosts"]):
        raise error(409, "Employer link requires verification")
    if payload.resume_id:
        await db.one(
            """SELECT id FROM resume_versions WHERE id=:resume
            AND profile_id=:actor AND confirmed_at IS NOT NULL""",
            resume=payload.resume_id,
        )
    await db.rows(
        """INSERT INTO applications(profile_id,job_id,resume_id)
        VALUES(:actor,:job,:resume) ON CONFLICT DO NOTHING""",
        job=job_id,
        resume=payload.resume_id,
    )
    row = await db.one(
        "SELECT id FROM applications WHERE profile_id=:actor AND job_id=:job", job=job_id
    )
    await db.rows(
        """INSERT INTO application_events(application_id,profile_id,event_key,
        event_type,origin) VALUES(:id,:actor,:key,'opened_employer_site','user')
        ON CONFLICT DO NOTHING""",
        id=row["id"],
        key=str(payload.event_key),
    )
    return {"applicationId": row["id"], "url": item["applicationUrl"]}


@router.get("/me/applications")
async def tracker(db: Personal, offset: Annotated[int, Query(ge=0, le=10000)] = 0) -> list[Row]:
    return await db.rows(
        """SELECT a.id,a.job_id,a.resume_id,a.created_at,j.title,e.name AS employer,
        x.event_type AS status,x.origin,x.occurred_at FROM applications a
        LEFT JOIN job_postings j ON j.id=a.job_id LEFT JOIN job_sources s ON j.source_id=s.id
        LEFT JOIN employers e ON e.id=s.employer_id JOIN LATERAL (
          SELECT event_type,origin,occurred_at FROM application_events v
          WHERE v.application_id=a.id AND v.profile_id=:actor
          ORDER BY (event_type='opened_employer_site'),occurred_at DESC,id DESC LIMIT 1
        ) x ON true WHERE a.profile_id=:actor ORDER BY x.occurred_at DESC,a.id LIMIT 50
        OFFSET :start""",
        start=offset,
    )


@router.get("/me/applications/{application_id}/events")
async def history(db: Personal, application_id: UUID) -> list[Row]:
    await db.one(
        "SELECT id FROM applications WHERE id=:id AND profile_id=:actor", id=application_id
    )
    return await db.rows(
        """SELECT id,event_type,origin,occurred_at,note FROM application_events
        WHERE application_id=:id AND profile_id=:actor ORDER BY occurred_at,id""",
        id=application_id,
    )


@router.post("/me/applications/{application_id}/events")
async def append_event(db: Personal, application_id: UUID, payload: Update) -> Row:
    if payload.occurred_at and payload.occurred_at > datetime.now(UTC):
        raise error(422, "Use a past or current date")
    await db.one(
        "SELECT id FROM applications WHERE id=:id AND profile_id=:actor", id=application_id
    )
    key = str(payload.event_key)
    row = await db.first(
        """INSERT INTO application_events(application_id,profile_id,event_key,
        event_type,origin,occurred_at,note) VALUES(:id,:actor,:key,:kind,'user',
        coalesce(:at,now()),:note) ON CONFLICT DO NOTHING
        RETURNING id,event_type,occurred_at,note""",
        id=application_id,
        key=key,
        kind=payload.event_type,
        at=payload.occurred_at,
        note=payload.note,
    )
    if row is None:
        row = await db.one(
            """SELECT id,event_type,occurred_at,note FROM application_events
            WHERE profile_id=:actor AND application_id=:id AND event_key=:key""",
            id=application_id,
            key=key,
        )
        if (
            row["eventType"] != payload.event_type
            or row["note"] != payload.note
            or (payload.occurred_at and row["occurredAt"] != payload.occurred_at)
        ):
            raise error(409, "Event key was already used")
    else:
        await db.emit("application.updated", row["id"], f"application:{row['id']}")
    return row

import asyncio
import hashlib
import json
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Request, Response
from pydantic import Field, StringConstraints

from .documents import DOCX, PDF, TEXT, extract
from .store import Input, Personal, Row, Store, encode, error

router = APIRouter(prefix="/me", tags=["Career profile"])
Label = Annotated[str, StringConstraints(min_length=1, max_length=100)]


class Details(Input):
    name: Label | None = None
    phone: str | None = Field(None, pattern=r"^\+?[0-9(). -]{7,32}$")
    email: str | None = Field(None, max_length=260, pattern=r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
    headline: str | None = Field(None, max_length=200)
    skills: list[Label] | None = Field(None, max_length=80)


class Career(Input):
    target_roles: list[Label] = Field(max_length=25)
    preferred_locations: list[Label] = Field(max_length=50)
    work_modes: list[Literal["remote", "hybrid", "onsite"]] = Field(max_length=3)
    personalization_enabled: bool
    details: Details


async def get_career(db: Store) -> Row:
    data = await db.first("""SELECT target_roles,preferred_locations,work_modes,
        personalization_enabled,
        details,updated_at FROM career_preferences WHERE profile_id=:actor""")
    return data or {
        "targetRoles": [],
        "preferredLocations": [],
        "workModes": [],
        "personalizationEnabled": False,
        "details": {},
    }


@router.get("/career")
async def profile(db: Personal) -> Row:
    return await get_career(db)


@router.put("/career")
async def preferences(payload: Career, db: Personal) -> Row:
    await db.rows(
        """INSERT INTO career_preferences AS c
        (profile_id,target_roles,preferred_locations,work_modes,personalization_enabled,details)
        VALUES (:actor,:roles,:locations,:modes,:enabled,CAST(:details AS jsonb))
        ON CONFLICT (profile_id) DO UPDATE SET target_roles=excluded.target_roles,
        preferred_locations=excluded.preferred_locations, work_modes=excluded.work_modes,
        personalization_enabled=excluded.personalization_enabled,
        details=excluded.details,updated_at=now()""",
        roles=payload.target_roles,
        locations=payload.preferred_locations,
        modes=payload.work_modes,
        enabled=payload.personalization_enabled,
        details=encode(payload.details),
    )
    return await get_career(db)


@router.delete("/career/evidence", status_code=204)
async def forget_evidence(db: Personal) -> None:
    await db.rows("DELETE FROM skill_evidence WHERE profile_id=:actor")
    await db.rows("""UPDATE career_preferences SET personalization_enabled=false,updated_at=now()
                   WHERE profile_id=:actor""")


@router.get("/resumes")
async def versions(db: Personal) -> list[Row]:
    return await db.rows("""SELECT v.id,v.version_number,v.media_type,v.extraction_status,
        v.suggested_fields,v.confirmed_fields,v.confirmed_at,v.created_at,
        a.resume_id IS NOT NULL AS active FROM resume_versions v
        LEFT JOIN active_resumes a ON a.profile_id=v.profile_id AND a.resume_id=v.id
        WHERE v.profile_id=:actor ORDER BY version_number DESC""")


@router.post(
    "/resumes",
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                media: {"schema": {"type": "string", "format": "binary"}}
                for media in (PDF, DOCX, TEXT)
            },
        }
    },
)
async def upload(request: Request, db: Personal) -> Row:
    media = request.headers.get("content-type", "").split(";")[0].lower()
    if media not in (PDF, DOCX, TEXT):
        raise error(415, "Attach a PDF, DOCX or text file")
    data = await request.body()
    if not 0 < len(data) <= 1048576:
        raise error(413, "Attach a nonempty file of at most 1 MiB")
    digest = hashlib.sha256(data).hexdigest()
    await db.lock("resume")
    if previous := await db.first(
        """SELECT id,version_number,extraction_status,suggested_fields
                FROM resume_versions WHERE profile_id=:actor AND sha256=:digest""",
        digest=digest,
    ):
        return previous
    if (await db.one("SELECT count(*) AS n FROM resume_versions WHERE profile_id=:actor"))[
        "n"
    ] >= 10:
        raise error(409, "Remove an older resume before adding another")
    try:
        suggestions = await asyncio.wait_for(asyncio.to_thread(extract, data, media), timeout=6)
    except Exception as exc:
        raise error(422, "Unreadable resume. Try a text file or enter details manually.") from exc
    identifier = uuid4()
    return await db.one(
        """INSERT INTO resume_versions(id, profile_id, version_number,
        storage_key,sha256,media_type,document,extraction_status,suggested_fields)
        SELECT :id,:actor,coalesce(max(version_number),0)+1,:key,:digest,:media,:data,:status,
            CAST(:fields AS jsonb) FROM resume_versions WHERE profile_id=:actor
        RETURNING id,version_number,extraction_status,suggested_fields""",
        id=identifier,
        key=f"private-db/{identifier}",
        digest=digest,
        media=media,
        data=data,
        status="ready" if suggestions else "failed",
        fields=json.dumps(suggestions),
    )


@router.get("/resumes/{resume_id}/file")
async def download(resume_id: UUID, db: Personal) -> Response:
    row = await db.one(
        """SELECT media_type,document FROM resume_versions
        WHERE id=:id AND profile_id=:actor AND document IS NOT NULL""",
        id=resume_id,
    )
    return Response(
        bytes(row["document"]),
        media_type=row["mediaType"],
        headers={
            "Content-Disposition": "attachment",
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.put("/resumes/{resume_id}/confirmation")
async def confirm(resume_id: UUID, approved: Details, db: Personal) -> Row:
    await db.lock("resume")
    fields = encode(approved)
    await db.one(
        """UPDATE resume_versions SET confirmed_fields=CAST(:fields AS jsonb),
        confirmed_at=now() WHERE id=:id AND profile_id=:actor RETURNING id""",
        id=resume_id,
        fields=fields,
    )
    await db.rows(
        """INSERT INTO active_resumes(profile_id,resume_id) VALUES (:actor,:id)
        ON CONFLICT (profile_id) DO UPDATE SET resume_id=excluded.resume_id""",
        id=resume_id,
    )
    await db.rows(
        """INSERT INTO career_preferences AS c (profile_id,details,personalization_enabled)
        VALUES(:actor, CAST(:fields AS jsonb),false) ON CONFLICT (profile_id)
        DO UPDATE SET details=c.details || excluded.details,updated_at=now()""",
        fields=fields,
    )
    return await get_career(db)


@router.delete("/resumes/{resume_id}", status_code=204)
async def remove(resume_id: UUID, db: Personal) -> None:
    await db.lock("resume")
    await db.rows("DELETE FROM resume_versions WHERE id=:id AND profile_id=:actor", id=resume_id)

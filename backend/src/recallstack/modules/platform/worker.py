"""Run separately with a worker login. No dispatch, calls or fetches at API startup."""

import argparse
import asyncio
import html
import re
from datetime import datetime
from uuid import UUID

import httpx
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from recallstack.shared.config import get_settings
from recallstack.shared.database import Database, DatabaseSessionFactory

from .inbox import dispatch
from .jobs import safe_link
from .store import Row, Store, unit

type Factory = DatabaseSessionFactory[AsyncSession]


class Posting(BaseModel):
    id: int = Field(gt=0)
    title: str = Field(min_length=1, max_length=500)
    content: str = Field(max_length=500000)
    location: dict[str, str | None] | None = None
    absolute_url: str = Field(max_length=3000)
    first_published: datetime | None = None


class Snapshot(BaseModel):
    jobs: list[Posting] = Field(max_length=5000)
    meta: dict[str, int]


def validate(snapshot: Snapshot, hosts: list[str]) -> None:
    if (
        not snapshot.jobs
        or len({j.id for j in snapshot.jobs}) != len(snapshot.jobs)
        or snapshot.meta.get("total") != len(snapshot.jobs)
        or any(not safe_link(j.absolute_url, hosts) or not j.title.strip() for j in snapshot.jobs)
    ):
        raise ValueError("Incomplete, empty or unsafe snapshot")


def describe(job: Posting) -> str:
    return " ".join(re.sub("<[^>]{0,1024}>", " ", html.unescape(job.content)).split())[:50000]


async def persist(db: Store, source: Row, snapshot: Snapshot, run: UUID) -> None:
    source_id = source["id"]
    validate(snapshot, source["allowedHosts"])
    await db.one(
        """SELECT id FROM job_import_runs WHERE id=:id AND status='running'
        AND source_id=:src FOR UPDATE""",
        id=run,
        src=source_id,
    )
    for job in snapshot.jobs:
        location = (job.location or {}).get("name") or ""
        mode = next((m for m in ("hybrid", "onsite", "remote") if m in location.lower()), None)
        countries = ["IN"] if re.search(r"\bindia\b", location, re.I) else []
        row = await db.one(
            """INSERT INTO job_postings(source_id,external_id,title,description,
            location_text,work_mode,eligible_countries,source_url,application_url,
            source_published_at,status,last_verified_at)
            VALUES(:src,:external,:title,:body,:place,:mode,:countries,:url,:url,:published,
            'open',now()) ON CONFLICT (source_id,external_id) DO UPDATE SET
            title=excluded.title,description=excluded.description,location_text=excluded.location_text,
            work_mode=excluded.work_mode,eligible_countries=excluded.eligible_countries,
            source_url=excluded.source_url,application_url=excluded.application_url,
            source_published_at=coalesce(excluded.source_published_at,
            job_postings.source_published_at),last_seen_at=now(),last_verified_at=now(),
            missing_count=0,status='open' RETURNING id""",
            src=source_id,
            external=str(job.id),
            title=job.title,
            body=describe(job),
            place=location,
            mode=mode,
            countries=countries,
            url=job.absolute_url,
            published=job.first_published,
        )
        await db.rows(
            "DELETE FROM job_skills WHERE job_id=:id AND requirement='mentioned'", id=row["id"]
        )
        await db.rows(
            """INSERT INTO job_skills(job_id,topic_id,requirement)
            SELECT DISTINCT j.id,t.id,'mentioned' FROM job_postings j
            JOIN public.topics t ON true LEFT JOIN topic_aliases a ON t.id=a.topic_id
            WHERE j.id=:id AND (strpos(lower(' '||j.title||' '||j.description||' '),
            lower(' '||t.name||' '))>0 OR strpos(lower(' '||j.title||' '||j.description||' '),
            lower(' '||a.alias||' '))>0) ON CONFLICT DO NOTHING""",
            id=row["id"],
        )
        await db.emit("job.opened", row["id"], f"job:{row['id']}")
    await db.rows(
        """UPDATE job_postings SET missing_count=missing_count+1,
        status=CASE WHEN missing_count>=1 THEN 'closed' ELSE 'missing' END
        WHERE source_id=:src AND status IN ('open','missing')
        AND NOT (external_id=ANY(CAST(:ids AS text[])))""",
        src=source_id,
        ids=[str(j.id) for j in snapshot.jobs],
    )
    await db.rows(
        """UPDATE job_import_runs SET status='succeeded',finished_at=now(),
        seen_count=:n,complete_snapshot=true WHERE id=:id""",
        n=len(snapshot.jobs),
        id=run,
    )
    await db.rows("UPDATE job_sources SET last_successful_sync_at=now() WHERE id=:id", id=source_id)


SOURCE = """SELECT id,external_board_key,allowed_hosts FROM job_sources
    WHERE id=:src AND enabled AND permission_status='approved' AND connector='greenhouse'"""


async def refresh(factory: Factory, identifier: UUID) -> None:
    async with unit(factory, worker=True) as db:
        source = await db.one(SOURCE, src=identifier)
        board = source["externalBoardKey"]
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", board) or not source["allowedHosts"]:
            raise ValueError("Source needs a board key and approved hosts")
        await db.rows(
            """UPDATE job_import_runs SET status='failed',finished_at=now()
            WHERE source_id=:src AND status='running' AND started_at<now()-interval '1 hour'""",
            src=identifier,
        )
        run = await db.first(
            """INSERT INTO job_import_runs(source_id) VALUES (:id)
                          ON CONFLICT DO NOTHING RETURNING id""",
            id=identifier,
        )
        if not run:
            return
    try:
        async with httpx.AsyncClient(timeout=20, trust_env=False) as client:
            url = f"https://boards-api.greenhouse.io/v1/boards/{board}/jobs?content=true"
            async with client.stream("GET", url) as response:
                response.raise_for_status()
                data = bytearray()
                async for chunk in response.aiter_bytes():
                    if len(data) + len(chunk) > 20000000:
                        raise ValueError("Snapshot too large")
                    data.extend(chunk)
        snapshot = Snapshot.model_validate_json(data)
        async with unit(factory, worker=True) as db:
            current = await db.one(SOURCE + " FOR UPDATE", src=identifier)
            if current != source:
                raise ValueError("Source changed during refresh")
            await persist(db, current, snapshot, run["id"])
    except Exception:
        async with unit(factory, worker=True) as db:
            await db.rows(
                """UPDATE job_import_runs SET status='failed',finished_at=now()
                WHERE id=:id AND status='running'""",
                id=run["id"],
            )
        raise RuntimeError("Source refresh failed. Previous snapshot preserved.") from None


async def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=UUID, help="Refresh one approved Greenhouse board")
    options = parser.parse_args()
    settings = get_settings()
    if not settings.platform_enabled:
        raise RuntimeError("Platform is disabled")
    database = Database(settings)
    try:
        if options.source:
            await refresh(database.session_factory, options.source)
        else:
            for _ in range(200):
                async with unit(database.session_factory, worker=True) as db:
                    if not await dispatch(db):
                        break
    finally:
        await database.close()


if __name__ == "__main__":
    asyncio.run(main())

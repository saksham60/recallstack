"""One durable inbox per learner. All delivery is opt-in and in-app."""

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query

from .store import Input, Personal, Row, Store

router = APIRouter(prefix="/me/notifications", tags=["Inbox"])
Category = Literal["jobs", "applications", "learning", "blog", "account", "interviews"]


class Choice(Input):
    enabled: bool


@router.get("")
async def inbox(db: Personal, unread: bool = False, offset: Annotated[int, Query(ge=0)] = 0) -> Row:
    count = await db.one("""SELECT count(*) AS total FROM notifications
        WHERE profile_id=:actor AND read_at IS NULL""")
    items = await db.rows(
        """SELECT id,title,body,category,target_type,target_id,created_at,read_at
        FROM notifications WHERE profile_id=:actor AND (NOT :unread OR read_at IS NULL)
        ORDER BY created_at DESC,id DESC LIMIT 50 OFFSET :start""",
        unread=unread,
        start=offset,
    )
    return {"unreadCount": count["total"], "items": items}


@router.get("/preferences")
async def preferences(db: Personal) -> list[Row]:
    return await db.rows("""SELECT category,enabled FROM notification_preferences
        WHERE profile_id=:actor AND channel='in_app' ORDER BY category""")


@router.put("/preferences/{category}")
async def preference(db: Personal, category: Category, payload: Choice) -> Row:
    return await db.one(
        """INSERT INTO notification_preferences(profile_id,category,channel,enabled)
        VALUES(:actor,:category,'in_app',:enabled) ON CONFLICT (profile_id,category,channel)
        DO UPDATE SET enabled=excluded.enabled,updated_at=now() RETURNING category,enabled""",
        category=category,
        enabled=payload.enabled,
    )


@router.post("/read-all", status_code=204)
async def read_all(db: Personal) -> None:
    await db.rows(
        "UPDATE notifications SET read_at=now() WHERE profile_id=:actor AND read_at IS NULL"
    )


@router.put("/{notification_id}/read", status_code=204)
async def read(db: Personal, notification_id: UUID) -> None:
    await db.one(
        """UPDATE notifications SET read_at=coalesce(read_at,now())
        WHERE profile_id=:actor AND id=:id RETURNING id""",
        id=notification_id,
    )


# Resolve recipients against current visibility and opt-in within the dispatch transaction.
RECIPIENTS = {
    "application.updated": """SELECT a.profile_id,'applications' AS category,'application' AS kind,
        a.application_id AS target,'Application updated' AS title
        FROM application_events a WHERE a.id=:resource""",
    "blog.published": """SELECT p.profile_id,'blog' AS category,'blog' AS kind,b.id AS target,
        'New ReasonAI article' AS title FROM blog_posts b
        JOIN notification_preferences p ON p.channel='in_app' AND p.category='blog' AND p.enabled
        WHERE b.id=:resource AND b.published_revision_id IS NOT NULL 
        AND b.owner_id<>p.profile_id""",
    "job.opened": """SELECT DISTINCT a.profile_id,'jobs' AS category,'job' AS kind,j.id AS target,
        'New saved search match' AS title FROM job_postings j JOIN job_sources s ON s.id=j.source_id
        JOIN employers e ON e.id=s.employer_id JOIN saved_searches a ON a.alerts_enabled
        WHERE j.id=:resource AND s.enabled AND s.permission_status='approved' AND j.status='open'
          AND j.last_verified_at>=now()-interval '72 hours'
          AND strpos(lower(j.title||' '||e.name||' '||j.description),
            lower(coalesce(a.filters->>'q','')))>0
          AND strpos(lower(coalesce(j.location_text,'')),
         lower(coalesce(a.filters->>'location','')))>0
          AND (coalesce(a.filters->>'mode','')='' OR a.filters->>'mode'=j.work_mode)
          AND (coalesce(a.filters->>'country','')='' 
          OR a.filters->>'country'=ANY(j.eligible_countries))
          AND (coalesce(a.filters->>'level','')='' OR lower(a.filters->>'level')=lower(j.seniority))
          AND a.created_at<=:occurred""",
}
DISPATCH = """WITH recipients AS ({}), added AS (
    INSERT INTO notifications(profile_id,event_id,category,title,body,target_type,target_id)
    SELECT r.profile_id,:id,r.category,r.title,'Open for details',r.kind,r.target
    FROM recipients r JOIN notification_preferences p
      ON p.profile_id=r.profile_id AND p.channel='in_app' AND p.category=r.category
      AND p.enabled AND p.updated_at<=:occurred
    ON CONFLICT DO NOTHING RETURNING id)
    INSERT INTO delivery_attempts(notification_id,channel,idempotency_key,status,attempt_count)
    SELECT id,'in_app','inbox/'||id,'sent',1 FROM added"""


async def dispatch(db: Store) -> bool:
    event = await db.first("""SELECT id,aggregate_id,event_type,occurred_at FROM event_outbox
        WHERE processed_at IS NULL AND available_at<=now() AND attempt_count<6
        ORDER BY available_at,id LIMIT 1 FOR UPDATE SKIP LOCKED""")
    if not event:
        return False
    kind = event["eventType"]
    resource = event["aggregateId"]
    try:
        async with db.session.begin_nested():
            if kind == "blog.unpublished":
                await db.rows(
                    """DELETE FROM notifications WHERE target_type='blog'
                    AND target_id=:resource AND NOT EXISTS (SELECT FROM blog_posts
                        WHERE id=:resource AND published_revision_id IS NOT NULL)""",
                    resource=resource,
                )
            else:
                # Only application-owned SQL constants can be chosen from this registry.
                await db.rows(
                    DISPATCH.format(RECIPIENTS[kind]),
                    id=event["id"],
                    resource=resource,
                    occurred=event["occurredAt"],
                )
    except Exception as exc:
        await db.rows(
            """UPDATE event_outbox SET attempt_count=attempt_count+1,
             failure_code=:code,available_at=now()+interval '1 minute' * power(2,attempt_count)
             WHERE id=:id""",
            id=event["id"],
            code=type(exc).__name__[:60],
        )
    else:
        await db.rows(
            """UPDATE event_outbox SET processed_at=now(),failure_code=NULL
                      WHERE id=:id""",
            id=event["id"],
        )
    return True

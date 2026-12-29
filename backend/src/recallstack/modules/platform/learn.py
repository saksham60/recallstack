"""Curated labs and global discovery reuse the existing catalog search and learner identity."""

from typing import Annotated, Literal, cast
from uuid import UUID

from fastapi import APIRouter, Query, Request
from pydantic import Field

from recallstack.modules.catalog.application.search import SearchFilters, SearchService
from recallstack.modules.knowledge.application.feed import FeedService

from .blog import PUBLISHED, SUMMARY, search_blog
from .jobs import Filters, detail, listing
from .profile import get_career
from .store import Input, Personal, Row, Store, encode, error

router = APIRouter(tags=["Learn and context"])
Exercise = Literal["eviction-strategy", "gridworld", "short-links", "review-a-change"]
LABS = {
    "eviction-strategy": (
        "Low-level design",
        "Extract an eviction policy",
        "Compare FIFO and LRU for the same reads. Which operations change recency?",
    ),
    "gridworld": (
        "Reinforcement learning",
        "Bellman updates on a 4x4 grid",
        "Reach the lower-right terminal. Reward is 1 on entry and 0 elsewhere.",
    ),
    "short-links": (
        "System design",
        "Scale a URL shortener",
        "Estimate origin reads, then discuss how you would invalidate a hot URL.",
    ),
    "review-a-change": (
        "AI-assisted coding",
        "Review a generated cache change",
        "A generated patch invalidates before committing a database write. Construct a "
        "concurrent failing trace, propose a fix and describe its tests.",
    ),
}


def labs(q: str = "") -> list[Row]:
    return [
        {"id": key, "domain": d, "title": title, "prompt": prompt}
        for key, (d, title, prompt) in LABS.items()
        if q.casefold() in f"{key} {d} {title} {prompt}".casefold()
    ]


class LabState(Input):
    notes: str = Field("", max_length=12000)
    capacity: int = Field(2, ge=1, le=20)
    accesses: list[str] = Field(default_factory=lambda: ["A", "B", "A", "C"], max_length=100)
    gamma: float = Field(0.9, ge=0, le=1)
    steps: int = Field(1, ge=0, le=40)
    rps: int = Field(1000, ge=1000, le=50000)
    hit_rate: float = Field(0, ge=0, le=1)


class Save(Input):
    expected_version: int = Field(ge=0)
    state: LabState


def simulate(exercise: Exercise, state: LabState) -> Row:
    if exercise == "short-links":
        return {"readsPerSecond": round(state.rps * (1 - state.hit_rate), 3)}
    if exercise == "eviction-strategy":
        traces: Row = {}
        for policy in ("fifo", "lru"):
            cache: list[str] = []
            log = []
            for key in state.accesses:
                if not 1 <= len(key) <= 32:
                    raise error(422, "Use keys between 1 and 32 characters")
                hit = key in cache
                if hit and policy == "lru":
                    cache.remove(key)
                if key not in cache:
                    cache.append(key)
                evicted = cache.pop(0) if len(cache) > state.capacity else None
                log.append({"hit": hit, "key": key, "order": cache.copy(), "evicted": evicted})
            traces[policy] = log
        return traces
    if exercise == "gridworld":
        values = [0.0] * 16
        policy_arrows = [""] * 16
        for _ in range(state.steps):
            previous = values.copy()
            for i in range(15):
                x, y = i % 4, i // 4
                options = [(1, "→", x < 3), (4, "↓", y < 3), (-1, "←", x > 0), (-4, "↑", y > 0)]
                scores = [
                    (1.0 if i + delta == 15 else state.gamma * previous[i + delta], arrow)
                    for delta, arrow, allowed in options
                    if allowed
                ]
                values[i] = max(score for score, _ in scores)
                policy_arrows[i] = "".join(a for score, a in scores if score == values[i])
        return {"values": values, "policy": policy_arrows}
    return {"checklist": ["Reproduce a race", "Explain the fix", "Test a delayed read"]}


@router.get("/learn")
async def learn(db: Personal) -> Row:
    domains = await db.rows("""SELECT d.id,d.name,d.slug,count(t.id) AS topic_count
        FROM public.domains d LEFT JOIN public.topics t ON t.domain_id=d.id
        WHERE d.is_active GROUP BY d.id ORDER BY d.sort_order,d.name""")
    recent = await db.rows("""SELECT exercise,version,updated_at FROM lab_workspaces
        WHERE profile_id=:actor ORDER BY updated_at DESC""")
    return {"domains": domains, "labs": labs(), "recent": recent}


@router.get("/learn/topics/{topic_id}")
async def topic(db: Personal, topic_id: UUID) -> Row:
    info = await db.one(
        "SELECT id,name,slug,description FROM public.topics WHERE id=:id", id=topic_id
    )
    info["related"] = await db.rows(
        """SELECT t.id,t.name,t.slug,e.relation_type FROM topic_edges e
        JOIN public.topics t ON t.id=e.target_topic_id WHERE e.source_topic_id=:id
        ORDER BY e.relation_type,t.name LIMIT 50""",
        id=topic_id,
    )
    return info


@router.get("/learn/labs/{exercise}")
async def lab(db: Personal, exercise: Exercise) -> Row:
    record = await db.first(
        """SELECT version,state FROM lab_workspaces
        WHERE profile_id=:actor AND exercise=:lab""",
        lab=exercise,
    )
    state = LabState.model_validate(record["state"] if record else {})
    return {
        "exercise": exercise,
        "version": record["version"] if record else 0,
        "state": state.model_dump(by_alias=True),
        "result": simulate(exercise, state),
    }


@router.put("/learn/labs/{exercise}")
async def save_lab(db: Personal, exercise: Exercise, payload: Save) -> Row:
    result = simulate(exercise, payload.state)
    await db.lock(exercise)
    current = await db.first(
        """SELECT version FROM lab_workspaces WHERE profile_id=:actor
        AND exercise=:lab""",
        lab=exercise,
    )
    if payload.expected_version != (current["version"] if current else 0):
        raise error(409, "Saved work changed. Reload the lab.")
    row = await db.one(
        """INSERT INTO lab_workspaces AS w(profile_id,exercise,state)
        VALUES(:actor,:lab,CAST(:data AS jsonb)) ON CONFLICT(profile_id,exercise)
        DO UPDATE SET state=excluded.state,version=w.version+1,updated_at=now()
        RETURNING exercise,version,state""",
        lab=exercise,
        data=encode(payload.state),
    )
    # A saved draft is practice, never proof of mastery or a verified assessment.
    await db.rows(
        """INSERT INTO skill_evidence(profile_id,topic_id,evidence_kind,
        source_namespace,source_ref,occurred_at)
        SELECT :actor,t.id,'practice','learn.lab',w.id::text,now()
        FROM lab_workspaces w JOIN career_preferences c ON c.profile_id=w.profile_id
        JOIN public.domains d ON d.slug='reasonai-labs' AND d.is_active
        JOIN public.topics t ON t.domain_id=d.id AND t.slug=w.exercise
        WHERE w.profile_id=:actor AND w.exercise=:lab AND c.personalization_enabled
        ON CONFLICT DO NOTHING""",
        lab=exercise,
    )
    return {**row, "result": result}


@router.get("/discover")
async def discover(
    db: Personal, request: Request, q: Annotated[str, Query(min_length=1, max_length=120)]
) -> Row:
    assert db.actor is not None
    service = cast(SearchService, request.app.state.search_service)
    results = await service.query(
        profile_id=db.actor, filters=SearchFilters(q, None, None, None, None, None, 1, 8)
    )
    return {
        "lessons": [
            {"id": r.content_item_id, "title": r.title, "slug": r.slug} for r in results.items
        ],
        "labs": labs(q),
        "articles": await search_blog(db, q, 8, 0),
        "jobs": await listing(db, Filters(q=q), 8),
    }


class Context(Input):
    surface: Literal["feed", "article", "job", "profile", "learn", "lab", "jobs"]
    resource_id: UUID | None = None
    exercise: Exercise | None = None


async def goals(db: Store) -> Row:
    career = await get_career(db)
    if not career["personalizationEnabled"]:
        return {}
    return {
        "recentPractice": await db.rows("""SELECT t.name,e.evidence_kind
           FROM skill_evidence e JOIN public.topics t ON t.id=e.topic_id
           WHERE e.profile_id=:actor ORDER BY e.occurred_at DESC LIMIT 6"""),
        "roles": career["targetRoles"],
        "modes": career["workModes"],
        "skills": career["details"].get("skills") or [],
    }


@router.post("/agent/context")
async def context(db: Personal, request: Request, payload: Context) -> Row:
    resource = payload.resource_id
    data: Row = {"surface": payload.surface, "goals": await goals(db)}
    if payload.surface == "job" and resource:
        item = await detail(db, resource)
        data["item"] = {k: item[k] for k in ("title", "employer", "skills", "description")}
        data["item"]["description"] = item["description"][:5000]
    elif payload.surface == "article" and resource:
        data["item"] = await db.one(
            SUMMARY + ",left(r.body_markdown,5000) AS body " + PUBLISHED + " AND p.id=:id",
            id=resource,
        )
    elif (
        payload.surface == "feed"
        and resource
        and hasattr(request.app.state, "knowledge_feed_service")
    ):
        service = cast(FeedService, request.app.state.knowledge_feed_service)
        story = await service.story(resource, profile_id=db.actor)
        data["item"] = {
            "title": story.title,
            "summary": story.summary,
            "whyItMatters": story.why_it_matters,
            "topics": story.topics,
        }
    elif payload.surface == "lab" and payload.exercise:
        work = await lab(db, payload.exercise)
        data["item"] = {
            "lab": LABS[payload.exercise],
            "state": work["state"],
            "result": work["result"],
        }
    elif payload.surface == "profile":
        details = (await get_career(db))["details"]
        data["missing"] = [k for k in ("name", "email", "phone", "skills") if not details.get(k)]
    elif payload.surface in ("learn", "jobs") or (payload.surface == "feed" and not resource):
        data["practice"] = labs()
    else:
        raise error(404, "Context unavailable")
    return data

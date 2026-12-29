"""Mix prepared stories with versioned originals. No discovery or model calls on scroll."""

import hashlib
import json
from datetime import UTC, datetime
from typing import Annotated, Literal, cast

from fastapi import APIRouter, Query, Request

from recallstack.modules.knowledge.application.cursor import CursorCodec, FeedCursor
from recallstack.modules.knowledge.application.ports import FeedPosition
from recallstack.modules.knowledge.domain.entities import STORY_VISIBILITY_WINDOW
from recallstack.modules.knowledge.domain.ranking import interest_terms

from .store import Personal, Row

router = APIRouter(tags=["Feed"])

PREFERENCES = """SELECT
    coalesce((SELECT jsonb_agg(jsonb_build_array(topic,weight,blocked) ORDER BY topic)
    FROM public.user_knowledge_topics WHERE profile_id=:actor),'[]') AS topics,
    coalesce((SELECT jsonb_agg(jsonb_build_array(s.key,s.enabled,p.enabled,p.weight)
    ORDER BY s.key) FROM public.knowledge_sources s LEFT JOIN public.user_knowledge_sources p
    ON s.id=p.source_id AND p.profile_id=:actor),'[]') AS sources,
    coalesce((SELECT minimum_importance FROM public.user_knowledge_preferences
              WHERE profile_id=:actor),0) AS threshold,
    coalesce((SELECT interest_prompt FROM public.user_knowledge_preferences
              WHERE profile_id=:actor),'') AS prompt"""

CARDS = """WITH cards AS (
    SELECT k.id,'story' AS kind,k.title,k.summary,k.why_it_matters,
        s.name AS source,k.canonical_url AS url,k.image_url,k.published_at,
        ARRAY(SELECT topic FROM public.knowledge_story_topics WHERE story_id=k.id
              ORDER BY topic) AS tags,coalesce(v.saved,false) AS saved,
        k.importance_score + k.quality_score/2 + coalesce(pref.weight,1)/4 AS quality
    FROM public.knowledge_stories k JOIN public.knowledge_sources s ON k.source_id=s.id
    LEFT JOIN public.user_story_state v ON v.story_id=k.id AND v.profile_id=:actor
    LEFT JOIN public.user_knowledge_sources pref ON pref.source_id=s.id AND pref.profile_id=:actor
    WHERE :news AND k.status='active' AND s.enabled AND coalesce(pref.enabled,true)
        AND NOT coalesce(v.hidden,false) AND k.importance_score>=:threshold
        AND k.published_at>=:floor AND k.created_at<=:anchor AND k.discovered_at<=:anchor
    UNION ALL
    SELECT b.id,'article',r.title,r.excerpt,NULL,'ReasonAI','/blog/'||b.slug,NULL,b.published_at,
        r.tags,coalesce(st.saved,false),1.0 FROM blog_posts b
    JOIN blog_revisions r ON r.id=b.published_revision_id
    LEFT JOIN blog_saves st ON st.profile_id=:actor AND st.post_id=b.id
    LEFT JOIN blog_feed_placements f ON f.post_id=b.id
    WHERE b.archived_at IS NULL AND NOT coalesce(st.hidden,false)
      AND ((:saved AND st.saved) OR (f.placed_at<=:anchor AND
          (f.expires_at IS NULL OR f.expires_at>now())))
), ranked AS (
    SELECT cards.*,CASE WHEN :personal THEN quality
      + coalesce((SELECT max(t.weight) FROM public.user_knowledge_topics t
          WHERE profile_id=:actor AND t.topic=ANY(tags)),0)
      + CASE WHEN EXISTS (SELECT FROM unnest(CAST(:terms AS text[])) w
          WHERE strpos(lower(title||' '||summary),w)>0) THEN 1 ELSE 0 END
      - extract(epoch FROM (CAST(:anchor AS timestamptz)-published_at))/86400.0
      ELSE 0 END AS score
    FROM cards WHERE published_at<=:anchor AND (NOT :saved OR saved)
      AND (:topic='' OR :topic=ANY(tags))
      AND NOT EXISTS(SELECT FROM public.user_knowledge_topics t WHERE t.profile_id=:actor
                     AND t.blocked AND t.topic=ANY(tags))
)
SELECT * FROM ranked WHERE NOT :after OR (score,published_at,id)<(:score,:published,:id)
ORDER BY score DESC,published_at DESC,id DESC LIMIT :limit"""


@router.get("/feed")
async def feed(
    db: Personal,
    request: Request,
    mode: Literal["latest", "for-you", "saved"] = "for-you",
    topic: Annotated[str, Query(max_length=80)] = "",
    cursor: str | None = None,
    limit: Annotated[int, Query(ge=1, le=50)] = 12,
) -> Row:
    now = datetime.now(UTC)
    prefs = await db.one(PREFERENCES)
    news = hasattr(request.app.state, "knowledge_feed_service")
    codec = cast(CursorCodec, request.app.state.platform_cursor)
    fingerprint = hashlib.sha256(
        json.dumps([prefs, news], default=str, sort_keys=True).encode()
    ).hexdigest()
    assert db.actor is not None
    context = {"topic": topic, "source": f"platform/{mode}", "fingerprint": fingerprint}
    page = codec.decode(cursor, profile_id=db.actor, now=now, **context) if cursor else None
    anchor = page.anchor if page else now
    position = page.position if page else None
    items = await db.rows(
        CARDS,
        news=news,
        threshold=prefs["threshold"],
        floor=now - STORY_VISIBILITY_WINDOW,
        anchor=anchor,
        saved=mode == "saved",
        personal=mode == "for-you",
        topic=topic,
        terms=list(interest_terms(prefs["prompt"])),
        after=bool(page),
        score=position.score if position else 0,
        published=position.published_at if position else now,
        id=position.story_id if position else db.actor,
        limit=limit + 1,
    )
    next_cursor = None
    if len(items) > limit:
        items.pop()
        last = items[-1]
        next_cursor = codec.encode(
            FeedCursor(anchor, FeedPosition(last["score"], last["publishedAt"], last["id"])),
            profile_id=db.actor,
            **context,
        )
    for row in items:
        del row["score"]
    return {"items": items, "nextCursor": next_cursor, "hasMore": next_cursor is not None}


@router.get("/feed/freshness")
async def freshness(db: Personal) -> Row:
    row = await db.one(
        """SELECT count(*) AS active,max(k.published_at) AS newest,
        max(k.discovered_at) AS latest_discovery FROM public.knowledge_stories k
        JOIN public.knowledge_sources s ON s.id=k.source_id AND s.enabled
        WHERE k.status='active' AND k.published_at BETWEEN :floor AND now()""",
        floor=datetime.now(UTC) - STORY_VISIBILITY_WINDOW,
    )
    return row

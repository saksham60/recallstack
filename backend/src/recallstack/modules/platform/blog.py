"""The public projection always follows the published revision pointer."""

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query
from pydantic import Field

from .profile import Label
from .store import Input, Personal, Public, Row, Store, error

router = APIRouter(tags=["Blog"])


class Draft(Input):
    title: str = Field(min_length=1, max_length=500)
    excerpt: str = Field(max_length=800)
    body_markdown: str = Field(min_length=1, max_length=150000)
    tags: list[Label] = Field(default_factory=list, max_length=12)
    expected_revision: int = Field(ge=0)


class CreatePost(Draft):
    slug: str = Field(max_length=160, pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$")


class Transition(Input):
    action: Literal["publish", "unpublish", "archive"]
    expected_revision: int = Field(ge=1)


class ReadingState(Input):
    saved: bool | None = None
    hidden: bool | None = None


PUBLISHED = """ FROM blog_posts p JOIN blog_revisions r ON r.post_id=p.id
    AND r.id=p.published_revision_id WHERE p.archived_at IS NULL AND p.published_at<=now() """
SUMMARY = """SELECT p.id,p.slug,p.published_at,r.title,r.excerpt,r.tags """


async def search_blog(db: Store, q: str, limit: int, offset: int) -> list[Row]:
    return await db.rows(
        SUMMARY
        + PUBLISHED
        + """
        AND strpos(lower(r.title||' '||r.excerpt||' '||array_to_string(r.tags,' ')),lower(:q))>0
        ORDER BY p.published_at DESC,p.id LIMIT :lim OFFSET :start""",
        q=q,
        lim=limit,
        start=offset,
    )


@router.get("/blog")
async def articles(
    db: Public,
    q: Annotated[str, Query(max_length=120)] = "",
    offset: Annotated[int, Query(ge=0)] = 0,
) -> list[Row]:
    return await search_blog(db, q, 20, offset)


@router.get("/blog/{slug}")
async def article(db: Public, slug: str) -> Row:
    return await db.one(SUMMARY + ", r.body_markdown " + PUBLISHED + " AND p.slug=:slug", slug=slug)


@router.put("/me/blog/{post_id}")
async def reading_state(db: Personal, post_id: UUID, payload: ReadingState) -> Row:
    if payload.saved is None and payload.hidden is None:
        raise error(422, "Choose save or hide")
    await db.one(SUMMARY + PUBLISHED + " AND p.id=:id", id=post_id)
    return await db.one(
        """INSERT INTO blog_saves(profile_id,post_id,saved,hidden)
        VALUES(:actor,:id,coalesce(:saved,false),coalesce(:hidden,false))
        ON CONFLICT (profile_id,post_id) DO UPDATE SET
        saved=coalesce(:saved,blog_saves.saved),hidden=coalesce(:hidden,blog_saves.hidden)
        RETURNING post_id,saved,hidden""",
        id=post_id,
        saved=payload.saved,
        hidden=payload.hidden,
    )


async def owner(db: Store) -> None:
    if not await db.first("SELECT profile_id FROM blog_owner WHERE profile_id=:actor"):
        raise error(403, "Only the designated author may edit this blog")


@router.get("/admin/blog")
async def drafts(db: Personal, offset: Annotated[int, Query(ge=0)] = 0) -> list[Row]:
    await owner(db)
    return await db.rows(
        """SELECT p.id,p.slug,p.archived_at,p.published_at,p.published_revision_id,
        r.title,r.version_number,r.created_at FROM blog_posts p JOIN LATERAL (
        SELECT title,version_number,created_at FROM blog_revisions WHERE post_id=p.id
        ORDER BY version_number DESC LIMIT 1) r ON true WHERE p.owner_id=:actor
        ORDER BY r.created_at DESC,p.id LIMIT 50 OFFSET :start""",
        start=offset,
    )


@router.get("/admin/blog/{post_id}")
async def preview(db: Personal, post_id: UUID, version: int | None = None) -> Row:
    await owner(db)
    return await db.one(
        """SELECT p.id,p.slug,p.published_revision_id,p.archived_at,
        r.id AS revision_id,r.version_number,r.title,r.excerpt,r.body_markdown,r.tags
        FROM blog_posts p JOIN blog_revisions r ON r.post_id=p.id WHERE p.id=:id
        AND p.owner_id=:actor AND r.version_number=coalesce(:version,r.version_number)
        ORDER BY r.version_number DESC LIMIT 1""",
        id=post_id,
        version=version,
    )


async def locked(db: Store, post_id: UUID, expected: int) -> Row:
    await owner(db)
    post = await db.one(
        """SELECT id,published_revision_id,archived_at FROM blog_posts
        WHERE owner_id=:actor AND id=:id FOR UPDATE""",
        id=post_id,
    )
    latest = await db.one(
        """SELECT id,version_number FROM blog_revisions
        WHERE post_id=:id ORDER BY version_number DESC LIMIT 1""",
        id=post_id,
    )
    if latest["versionNumber"] != expected or post["archivedAt"]:
        raise error(409, "Draft changed or archived. Reload before editing.")
    post["revision"] = latest["id"]
    return post


async def revision(db: Store, identifier: UUID, payload: Draft) -> Row:
    return await db.one(
        """INSERT INTO blog_revisions
        (post_id,author_id,version_number,title,excerpt,body_markdown,tags)
        VALUES(:post,:actor,:version,:title,:excerpt,:body,:tags)
        RETURNING post_id,id AS revision_id,version_number""",
        post=identifier,
        version=payload.expected_revision + 1,
        title=payload.title,
        excerpt=payload.excerpt,
        body=payload.body_markdown,
        tags=payload.tags,
    )


@router.post("/admin/blog", status_code=201)
async def create(db: Personal, payload: CreatePost) -> Row:
    await owner(db)
    if payload.expected_revision != 0:
        raise error(409, "New posts start at revision zero")
    row = await db.one(
        "INSERT INTO blog_posts(owner_id,slug) VALUES(:actor,:slug) RETURNING id", slug=payload.slug
    )
    return await revision(db, row["id"], payload)


@router.post("/admin/blog/{post_id}/revisions")
async def revise(db: Personal, post_id: UUID, payload: Draft) -> Row:
    await locked(db, post_id, payload.expected_revision)
    return await revision(db, post_id, payload)


@router.post("/admin/blog/{post_id}/publication")
async def publish(db: Personal, post_id: UUID, payload: Transition) -> Row:
    post = await locked(db, post_id, payload.expected_revision)
    old = post["publishedRevisionId"]
    if payload.action == "publish":
        if old != post["revision"]:
            await db.rows(
                """UPDATE blog_posts SET published_at=coalesce(published_at,now()),
                published_revision_id=:revision WHERE id=:id AND owner_id=:actor""",
                id=post_id,
                revision=post["revision"],
            )
            if old is None:
                await db.rows(
                    """INSERT INTO blog_feed_placements(post_id,expires_at)
                    VALUES (:id,now()+interval '7 days') ON CONFLICT DO NOTHING""",
                    id=post_id,
                )
                await db.emit("blog.published", post_id, f"published:{post_id}")
    else:
        await db.rows(
            """UPDATE blog_posts SET published_at=NULL,published_revision_id=NULL,
            archived_at=CASE WHEN :archive THEN now() END WHERE id=:id AND owner_id=:actor""",
            id=post_id,
            archive=payload.action == "archive",
        )
        await db.rows("DELETE FROM blog_feed_placements WHERE post_id=:id", id=post_id)
        if old is not None:
            await db.emit("blog.unpublished", post_id, f"unpublished:{old}")
    return await db.one(
        """SELECT id,published_at,published_revision_id,archived_at
        FROM blog_posts WHERE id=:id AND owner_id=:actor""",
        id=post_id,
    )

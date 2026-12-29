"""Exercise the HTTP boundary as two different users under the actual non-owner roles."""

from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from recallstack.main import create_app
from recallstack.modules.identity.presentation.dependencies import get_current_user
from recallstack.modules.platform.inbox import dispatch
from recallstack.modules.platform.store import unit
from recallstack.modules.platform.topics import seed
from recallstack.modules.platform.worker import Snapshot, persist
from recallstack.shared.auth import CurrentUser
from recallstack.shared.config import Settings
from recallstack.shared.database import SqlAlchemySessionFactory

pytestmark = pytest.mark.integration


@pytest.fixture
async def platform(migrated_database_url):
    engine = create_async_engine(migrated_database_url)
    owner, reader, source, employer = uuid4(), uuid4(), uuid4(), uuid4()
    try:
        async with engine.connect() as conn:
            await conn.begin()
            for uid in (owner, reader):
                await conn.execute(text("INSERT INTO auth.users(id) VALUES(:uid)"), {"uid": uid})
                await conn.execute(text("INSERT INTO profiles(id) VALUES(:uid)"), {"uid": uid})
            await conn.execute(
                text("INSERT INTO reasonai_platform.blog_owner(profile_id) VALUES (:owner)"),
                {"owner": owner},
            )
            await conn.execute(
                text("""INSERT INTO reasonai_platform.employers(id,slug,name)
                VALUES (:id,'acme-board','Acme')"""),
                {"id": employer},
            )
            await conn.execute(
                text("""INSERT INTO reasonai_platform.job_sources(id,employer_id,
                connector,external_board_key,attribution_url,permission_status,enabled,allowed_hosts)
                VALUES(:src,:company,'greenhouse','acme','https://example.org','approved',true,
                ARRAY['example.org'])"""),
                {"src": source, "company": employer},
            )
            await conn.execute(
                text("""INSERT INTO public.knowledge_stories(source_id,canonical_url,
                canonical_hash,title,summary,why_it_matters,image_url,image_key,published_at,
                importance_score,quality_score) SELECT id,'https://example.org/news',:digest,
                'Fresh','Update','Context','https://example.org/art',:image,
                now()-interval '1 hour',
                0.9,0.9 FROM public.knowledge_sources WHERE key='web'"""),
                {"digest": uuid4().hex, "image": uuid4().hex},
            )
            factory = SqlAlchemySessionFactory(
                async_sessionmaker(
                    conn, expire_on_commit=False, join_transaction_mode="create_savepoint"
                )
            )
            async with factory.create_session() as session, session.begin():
                await seed(session)
                await seed(session)
            app = create_app(
                Settings(
                    app_env="test",
                    database_url=migrated_database_url,
                    supabase_project_url="https://example.supabase.co",
                    platform_enabled=True,
                    platform_cursor_secret="x" * 32,
                    knowledge_enabled=True,
                    knowledge_cursor_secret="y" * 32,
                )
            )
            async with app.router.lifespan_context(app):
                app.state.database = SimpleNamespace(session_factory=factory)

                def login(uid):
                    app.dependency_overrides[get_current_user] = lambda: CurrentUser(
                        uid, uid, frozenset({"admin", "content_editor"})
                    )

                async with httpx.AsyncClient(
                    transport=httpx.ASGITransport(app=app), base_url="https://test/api/v1/"
                ) as client:
                    yield SimpleNamespace(
                        client=client,
                        login=login,
                        owner=owner,
                        reader=reader,
                        factory=factory,
                        source=source,
                    )
            await conn.rollback()
    finally:
        await engine.dispose()


async def drain(platform):
    for _ in range(8):
        async with unit(platform.factory, worker=True) as db:
            if not await dispatch(db):
                return
    pytest.fail("Outbox did not drain")


async def test_authorization_publication_feed_and_inbox(platform):
    p = platform
    c = p.client
    assert (await c.get("me/career")).status_code == 401
    p.login(p.reader)
    assert (await c.get("admin/blog")).status_code == 403
    await c.put("me/notifications/preferences/blog", json={"enabled": True})
    draft = {
        "title": "Original",
        "excerpt": "Cache notes",
        "bodyMarkdown": "Private content",
        "tags": ["cache"],
        "expectedRevision": 0,
    }
    assert (await c.post("admin/blog", json={**draft, "slug": "cache"})).status_code == 403
    p.login(p.owner)
    create = await c.post("admin/blog", json={**draft, "slug": "cache"})
    assert create.status_code == 201, create.text
    post = create.json()["postId"]
    path = f"admin/blog/{post}"
    assert (await c.get("blog/cache")).status_code == 404
    for _ in range(2):
        result = await c.post(
            path + "/publication", json={"action": "publish", "expectedRevision": 1}
        )
        assert result.status_code == 200, result.text
    second = {**draft, "title": "Draft edit", "expectedRevision": 1}
    assert (await c.post(path + "/revisions", json=second)).status_code == 200
    assert (await c.post(path + "/revisions", json=second)).status_code == 409
    assert (await c.get(path)).json()["title"] == "Draft edit"
    p.login(p.reader)
    assert (await c.get("blog/cache")).json()["title"] == "Original"
    assert (await c.get(path)).status_code == 403
    page = (await c.get("feed", params={"mode": "latest", "limit": 1})).json()
    assert page["items"][0]["id"] == post and page["nextCursor"]
    params = {"mode": "latest", "cursor": page["nextCursor"]}
    assert (await c.get("feed", params=params)).json()["items"][0]["kind"] == "story"
    await c.put(f"me/blog/{post}", json={"saved": True})
    assert (await c.get("feed?mode=saved")).json()["items"][0]["saved"]
    await drain(p)
    await drain(p)
    inbox = (await c.get("me/notifications")).json()
    assert inbox["unreadCount"] == 1
    notification = inbox["items"][0]["id"]
    p.login(p.owner)
    assert (await c.get("feed", params=params)).status_code == 422
    assert (await c.put(f"me/notifications/{notification}/read")).status_code == 404
    await c.post(path + "/publication", json={"action": "unpublish", "expectedRevision": 2})
    assert (await c.get("blog/cache")).status_code == 404
    await drain(p)
    p.login(p.reader)
    assert not (await c.get("feed?mode=saved")).json()["items"]
    assert not (await c.get("me/notifications")).json()["items"]


async def test_resume_confirmation_privacy_and_workspace(platform):
    p = platform
    c = p.client
    p.login(p.reader)
    resume = b"Test User\nuser@example.org\n+91 9876543210"
    upload = await c.post("me/resumes", content=resume, headers={"content-type": "text/plain"})
    assert upload.status_code == 200, upload.text
    assert upload.json()["suggestedFields"]["email"] == "user@example.org"
    assert not (await c.get("me/career")).json()["details"]
    path = "me/resumes/" + upload.json()["id"]
    assert (await c.put(path + "/confirmation", json={"name": "Chosen"})).json()["details"] == {
        "name": "Chosen"
    }
    assert (await c.get(path + "/file")).content == resume
    pref = {
        "targetRoles": ["Backend"],
        "preferredLocations": ["India"],
        "workModes": ["remote"],
        "personalizationEnabled": True,
        "details": {"phone": "9876543210", "skills": ["Python"]},
    }
    assert (await c.put("me/career", json=pref)).status_code == 200
    context = await c.post("agent/context", json={"surface": "profile"})
    assert "9876543210" not in context.text and context.json()["goals"]["roles"] == ["Backend"]
    work = {"expectedVersion": 0, "state": {"capacity": 2, "notes": "private"}}
    url = "learn/labs/eviction-strategy"
    assert (await c.put(url, json=work)).json()["result"]["lru"][-1]["evicted"] == "B"
    assert (await c.put(url, json=work)).status_code == 409
    result = (await c.post("agent/context", json={"surface": "learn"})).json()
    assert result["goals"]["recentPractice"][0]["evidenceKind"] == "practice"
    assert (await c.delete("me/career/evidence")).status_code == 204
    assert (await c.post("agent/context", json={"surface": "learn"})).json()["goals"] == {}
    p.login(p.owner)
    assert not (await c.get("me/resumes")).json()
    assert (await c.get(path + "/file")).status_code == 404
    assert (await c.get(url)).json()["version"] == 0
    p.login(p.reader)
    assert (await c.delete(path)).status_code == 204
    assert not (await c.get("me/resumes")).json()


async def test_refresh_apply_and_retry(platform):
    p = platform
    c = p.client
    p.login(p.reader)
    await c.put("me/notifications/preferences/jobs", json={"enabled": True})
    search = {"name": "Python", "filters": {"q": "python", "country": "IN"}, "alertsEnabled": True}
    assert (await c.put(f"me/saved-searches/{uuid4()}", json=search)).status_code == 200
    for _ in range(2):
        async with unit(p.factory, worker=True) as db:
            src = await db.one("SELECT id,allowed_hosts FROM job_sources WHERE id=:id", id=p.source)
            run = await db.one(
                "INSERT INTO job_import_runs(source_id) VALUES(:id) RETURNING id", id=p.source
            )
            snapshot = Snapshot.model_validate(
                {
                    "meta": {"total": 1},
                    "jobs": [
                        {
                            "id": 10,
                            "title": "Python engineer",
                            "location": {"name": "Remote India"},
                            "content": "&lt;p&gt;Test&lt;/p&gt;",
                            "absolute_url": "https://example.org/role",
                        }
                    ],
                }
            )
            await persist(db, src, snapshot, run["id"])
    await drain(p)
    assert (await c.get("me/notifications")).json()["unreadCount"] == 1
    results = (await c.get("jobs?country=IN&mode=remote")).json()["items"]
    assert len(results) == 1
    job = results[0]["id"]
    assert (await c.get(f"jobs/{job}")).json()["canApply"]
    assert (await c.put(f"me/saved-jobs/{job}")).status_code == 204
    assert len((await c.get("jobs?saved=true")).json()["items"]) == 1
    key = {"eventKey": str(uuid4())}
    for _ in range(2):
        result = await c.post(f"jobs/{job}/open", json=key)
        assert result.status_code == 200, result.text
    tracker = (await c.get("me/applications")).json()
    assert len(tracker) == 1 and tracker[0]["status"] == "opened_employer_site"
    path = f"me/applications/{tracker[0]['id']}/events"
    event = {"eventKey": str(uuid4()), "eventType": "submitted_confirmed"}
    assert (await c.post(path, json=event)).status_code == 422
    event["eventType"] = "applied_self_reported"
    for _ in range(2):
        assert (await c.post(path, json=event)).status_code == 200
    assert len((await c.get(path)).json()) == 2
    p.login(p.owner)
    assert (await c.get(path)).status_code == 404
    assert (await c.post(path, json=event)).status_code == 404
    assert not (await c.get("me/applications")).json()

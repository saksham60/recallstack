"""Contract tests for the additive platform data model on disposable PostgreSQL."""

from uuid import uuid4

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.exc import IntegrityError

pytestmark = pytest.mark.integration


def test_platform_security_and_preservation(migrated_database_url: str) -> None:
    engine = create_engine(migrated_database_url)
    try:
        with engine.connect() as connection, connection.begin():
            tables = connection.execute(
                text(
                    "SELECT c.relname, c.relrowsecurity "
                    "FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace "
                    "WHERE n.nspname = 'reasonai_platform' AND c.relkind = 'r'"
                )
            ).all()
            expected = {
                "career_preferences",
                "lab_workspaces",
                "resume_versions",
                "active_resumes",
                "topic_edges",
                "topic_aliases",
                "skill_evidence",
                "employers",
                "job_sources",
                "job_import_runs",
                "job_postings",
                "job_skills",
                "saved_jobs",
                "saved_searches",
                "applications",
                "application_events",
                "blog_owner",
                "blog_posts",
                "blog_revisions",
                "blog_topics",
                "blog_saves",
                "blog_feed_placements",
                "event_outbox",
                "notification_preferences",
                "notifications",
                "delivery_attempts",
            }
            assert {row.relname for row in tables} == expected
            assert all(row.relrowsecurity for row in tables)
            acl_leaks = connection.execute(
                text(
                    "SELECT count(*) FROM pg_class c "
                    "JOIN pg_namespace n ON n.oid = c.relnamespace "
                    "CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, "
                    "acldefault('r', c.relowner))) a "
                    "WHERE n.nspname = 'reasonai_platform' AND c.relkind = 'r' "
                    "AND (a.grantee = 0 OR a.grantee IN "
                    "(SELECT oid FROM pg_roles "
                    "WHERE rolname IN ('anon', 'authenticated', 'service_role')))"
                )
            ).scalar_one()
            assert acl_leaks == 0
            schema_leaks = connection.execute(
                text(
                    "SELECT count(*) FROM pg_namespace n CROSS JOIN LATERAL "
                    "aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) a "
                    "WHERE n.nspname = 'reasonai_platform' AND "
                    "(a.grantee = 0 OR a.grantee IN (SELECT oid FROM pg_roles "
                    "WHERE rolname IN ('anon', 'authenticated', 'service_role')))"
                )
            ).scalar_one()
            assert schema_leaks == 0
            # Existing canonical identity, topics, catalog and learning tables remain.
            for relation in (
                "public.profiles",
                "public.topics",
                "public.content_items",
                "public.user_progress",
                "public.knowledge_stories",
            ):
                assert connection.execute(
                    text("SELECT to_regclass(:relation) IS NOT NULL"), {"relation": relation}
                ).scalar_one()
    finally:
        engine.dispose()


def test_owner_only_publish_binding(migrated_database_url: str) -> None:
    engine = create_engine(migrated_database_url)
    try:
        # Do not persist test identities, content or owner configuration.
        with engine.connect() as connection:
            transaction = connection.begin()
            try:
                owner, other = uuid4(), uuid4()
                for profile_id in (owner, other):
                    connection.execute(
                        text("INSERT INTO auth.users(id) VALUES (:id)"), {"id": profile_id}
                    )
                    connection.execute(
                        text("INSERT INTO public.profiles(id) VALUES (:id)"), {"id": profile_id}
                    )

                with pytest.raises(IntegrityError), connection.begin_nested():
                    connection.execute(
                        text(
                            "INSERT INTO reasonai_platform.blog_posts(owner_id, slug) "
                            "VALUES (:owner, 'must-fail')"
                        ),
                        {"owner": owner},
                    )
                connection.execute(
                    text("INSERT INTO reasonai_platform.blog_owner(profile_id) VALUES (:id)"),
                    {"id": owner},
                )
                with pytest.raises(IntegrityError), connection.begin_nested():
                    connection.execute(
                        text("INSERT INTO reasonai_platform.blog_owner(profile_id) VALUES (:id)"),
                        {"id": other},
                    )
                with pytest.raises(IntegrityError), connection.begin_nested():
                    connection.execute(
                        text(
                            "INSERT INTO reasonai_platform.blog_posts(owner_id, slug) "
                            "VALUES (:owner, 'wrong-owner')"
                        ),
                        {"owner": other},
                    )
                posts = [
                    connection.execute(
                        text(
                            "INSERT INTO reasonai_platform.blog_posts(owner_id, slug) "
                            "VALUES (:owner, :slug) RETURNING id"
                        ),
                        {"owner": owner, "slug": slug},
                    ).scalar_one()
                    for slug in ("first-test", "second-test")
                ]
                revision_sql = text(
                    "INSERT INTO reasonai_platform.blog_revisions("
                    "post_id, author_id, version_number, title, body_markdown) "
                    "VALUES (:post, :author, 1, 'Example', 'Body') RETURNING id"
                )
                with pytest.raises(IntegrityError), connection.begin_nested():
                    connection.execute(revision_sql, {"post": posts[0], "author": other})
                rev = connection.execute(
                    revision_sql, {"post": posts[0], "author": owner}
                ).scalar_one()
                publish_sql = text(
                    "UPDATE reasonai_platform.blog_posts SET published_revision_id = :rev, "
                    "published_at = now() WHERE id = :post"
                )
                with pytest.raises(IntegrityError), connection.begin_nested():
                    connection.execute(publish_sql, {"rev": rev, "post": posts[1]})
                connection.execute(publish_sql, {"rev": rev, "post": posts[0]})
            finally:
                transaction.rollback()
    finally:
        engine.dispose()


def test_job_receipt_and_resume_ownership(migrated_database_url: str) -> None:
    engine = create_engine(migrated_database_url)
    try:
        with engine.connect() as connection:
            transaction = connection.begin()
            try:
                first, second = uuid4(), uuid4()
                for profile_id in (first, second):
                    connection.execute(
                        text("INSERT INTO auth.users(id) VALUES (:id)"), {"id": profile_id}
                    )
                    connection.execute(
                        text("INSERT INTO public.profiles(id) VALUES (:id)"), {"id": profile_id}
                    )
                resume_id = connection.execute(
                    text(
                        "INSERT INTO reasonai_platform.resume_versions("
                        "profile_id, version_number, storage_key, sha256, media_type) "
                        "VALUES (:id, 1, 'private/test-resume', :digest, 'application/pdf') "
                        "RETURNING id"
                    ),
                    {"id": first, "digest": "0" * 64},
                ).scalar_one()
                with pytest.raises(IntegrityError), connection.begin_nested():
                    connection.execute(
                        text(
                            "INSERT INTO reasonai_platform.active_resumes(profile_id, resume_id) "
                            "VALUES (:profile, :resume)"
                        ),
                        {"profile": second, "resume": resume_id},
                    )
                employer = connection.execute(
                    text(
                        "INSERT INTO reasonai_platform.employers(slug, name) "
                        "VALUES ('test-employer', 'Test Employer') RETURNING id"
                    )
                ).scalar_one()
                source = connection.execute(
                    text(
                        "INSERT INTO reasonai_platform.job_sources("
                        "employer_id, connector, external_board_key, attribution_url) "
                        "VALUES (:id, 'test', 'test-board', 'https://example.test') RETURNING id"
                    ),
                    {"id": employer},
                ).scalar_one()
                with pytest.raises(IntegrityError), connection.begin_nested():
                    connection.execute(
                        text("UPDATE reasonai_platform.job_sources SET enabled=true WHERE id=:id"),
                        {"id": source},
                    )
                job = connection.execute(
                    text(
                        "INSERT INTO reasonai_platform.job_postings("
                        "source_id, external_id, title, description, source_url, application_url) "
                        "VALUES (:source, 'test-job', 'Test Job', 'Test', "
                        "'https://example.test/job', 'https://example.test/apply') RETURNING id"
                    ),
                    {"source": source},
                ).scalar_one()
                application = connection.execute(
                    text(
                        "INSERT INTO reasonai_platform.applications(profile_id, job_id) "
                        "VALUES (:profile, :job) RETURNING id"
                    ),
                    {"profile": first, "job": job},
                ).scalar_one()
                event_sql = text(
                    "INSERT INTO reasonai_platform.application_events("
                    "application_id, profile_id, event_key, event_type, origin, receipt_ref) "
                    "VALUES (:app, :profile, :key, :kind, :origin, :receipt)"
                )
                values = {
                    "app": application,
                    "profile": first,
                    "key": "event",
                    "kind": "submitted_confirmed",
                    "origin": "system",
                    "receipt": None,
                }
                with pytest.raises(IntegrityError), connection.begin_nested():
                    connection.execute(event_sql, values)
                with pytest.raises(IntegrityError), connection.begin_nested():
                    connection.execute(event_sql, {**values, "origin": "provider"})
                with pytest.raises(IntegrityError), connection.begin_nested():
                    connection.execute(
                        event_sql, {**values, "profile": second, "kind": "opened_employer_site"}
                    )
                connection.execute(
                    event_sql, {**values, "kind": "applied_self_reported", "origin": "user"}
                )
                with pytest.raises(IntegrityError), connection.begin_nested():
                    connection.execute(
                        event_sql, {**values, "kind": "applied_self_reported", "origin": "user"}
                    )
            finally:
                transaction.rollback()
    finally:
        engine.dispose()

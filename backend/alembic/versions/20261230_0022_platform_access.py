"""Backend-only capabilities. No web roles, credentials, board or author are provisioned."""

from alembic import op

revision = "20261230_0022"
down_revision = "20261229_0021"
branch_labels = None
depends_on = None

ACTOR = "nullif(current_setting('reasonai.actor',true),'')::uuid"
OWN = f"profile_id = {ACTOR}"


def upgrade() -> None:
    # Roles are cluster-wide. Upgrade tests use a second DB in the same cluster.
    for role in ("reasonai_api", "reasonai_worker"):
        op.execute(
            f"""
            DO $$ BEGIN
              IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='{role}') THEN
                CREATE ROLE {role} NOLOGIN NOINHERIT NOBYPASSRLS;
              ELSIF EXISTS (SELECT FROM pg_roles WHERE rolname='{role}'
                            AND (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb))
                 OR EXISTS (SELECT FROM pg_auth_members WHERE member='{role}'::regrole) THEN
                RAISE EXCEPTION 'Unsafe existing capability role {role}';
              END IF;
            END $$"""  # noqa: S608 - static role names only
        )
        op.execute(f"GRANT USAGE ON SCHEMA reasonai_platform, public TO {role}")

    op.execute(
        "ALTER TABLE reasonai_platform.career_preferences ADD COLUMN details jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(details)='object')"
    )
    op.execute(
        "ALTER TABLE reasonai_platform.resume_versions ADD COLUMN document bytea CHECK(octet_length(document)<=1048576)"
    )
    op.execute(
        "ALTER TABLE reasonai_platform.job_sources ADD COLUMN allowed_hosts text[] NOT NULL DEFAULT '{}'"
    )
    op.execute(
        "ALTER TABLE reasonai_platform.job_postings ADD COLUMN missing_count int NOT NULL DEFAULT 0"
    )
    op.execute(
        "ALTER TABLE reasonai_platform.application_events ADD COLUMN note text CHECK(length(note)<=1000)"
    )
    op.execute(
        "CREATE UNIQUE INDEX ux_tracker_profile_job ON reasonai_platform.applications(profile_id,job_id)"
    )
    op.execute(
        "ALTER TABLE reasonai_platform.blog_revisions ADD COLUMN tags text[] NOT NULL DEFAULT '{}'"
    )
    op.execute(
        "ALTER TABLE reasonai_platform.blog_saves ADD COLUMN saved boolean NOT NULL DEFAULT true, ADD COLUMN hidden boolean NOT NULL DEFAULT false"
    )
    op.execute("ALTER TABLE reasonai_platform.event_outbox ADD COLUMN failure_code varchar(60)")
    op.execute("""CREATE TABLE reasonai_platform.lab_workspaces (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        profile_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
        exercise text NOT NULL, state jsonb NOT NULL CHECK(jsonb_typeof(state)='object'),
        version integer NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(profile_id,exercise))""")
    op.execute("ALTER TABLE reasonai_platform.lab_workspaces ENABLE ROW LEVEL SECURITY")
    op.execute("REVOKE ALL ON reasonai_platform.lab_workspaces FROM PUBLIC")
    op.execute("""DO $$ DECLARE r text; BEGIN
        FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
            IF EXISTS (SELECT FROM pg_roles WHERE rolname=r) THEN
                EXECUTE format('REVOKE ALL ON reasonai_platform.lab_workspaces FROM %I',r);
            END IF;
        END LOOP;
    END $$""")

    def grant(table: str, ops: str, condition: str, *, worker: bool = False) -> None:
        target = "reasonai_worker" if worker else "reasonai_api"
        name = "reasonai_platform." + table
        op.execute(f"GRANT {ops} ON {name} TO {target}")
        op.execute(
            f"CREATE POLICY {target}_scope ON {name} TO {target} USING ({condition}) WITH CHECK ({condition})"
        )

    for table in (
        "career_preferences",
        "active_resumes",
        "saved_jobs",
        "saved_searches",
        "blog_saves",
        "notification_preferences",
        "lab_workspaces",
    ):
        grant(table, "SELECT, INSERT, UPDATE, DELETE", OWN)
    grant("resume_versions", "SELECT, INSERT, UPDATE(confirmed_fields, confirmed_at), DELETE", OWN)
    grant("applications", "SELECT, INSERT", OWN)
    grant("application_events", "SELECT", OWN)
    op.execute("GRANT INSERT ON reasonai_platform.application_events TO reasonai_api")
    op.execute(f"""CREATE POLICY user_events ON reasonai_platform.application_events AS RESTRICTIVE
        FOR INSERT TO reasonai_api WITH CHECK ({OWN} AND origin='user'
        AND event_type <> 'submitted_confirmed' AND receipt_ref IS NULL)""")
    grant("skill_evidence", "SELECT, INSERT, DELETE", OWN)
    op.execute("""CREATE POLICY practice_only ON reasonai_platform.skill_evidence AS RESTRICTIVE
        FOR INSERT TO reasonai_api WITH CHECK (
            evidence_kind='practice' AND source_namespace='learn.lab'
            AND EXISTS (SELECT FROM reasonai_platform.career_preferences c
                         WHERE c.personalization_enabled)
            AND EXISTS (SELECT FROM reasonai_platform.lab_workspaces w
                         WHERE w.id::text=source_ref))""")
    grant("notifications", "SELECT, UPDATE(read_at)", OWN)
    grant("blog_owner", "SELECT", OWN)
    grant(
        "blog_posts",
        "SELECT, INSERT, UPDATE",
        f"owner_id={ACTOR} OR published_revision_id IS NOT NULL",
    )
    op.execute(f"""CREATE POLICY author_write ON reasonai_platform.blog_posts AS RESTRICTIVE
        FOR UPDATE TO reasonai_api USING (owner_id={ACTOR}) WITH CHECK (owner_id={ACTOR})""")
    op.execute(f"""CREATE POLICY author_insert ON reasonai_platform.blog_posts AS RESTRICTIVE
        FOR INSERT TO reasonai_api WITH CHECK (owner_id={ACTOR})""")
    grant(
        "blog_revisions",
        "SELECT, INSERT",
        f"""author_id={ACTOR} OR EXISTS(
        SELECT FROM reasonai_platform.blog_posts p WHERE p.published_revision_id=blog_revisions.id)""",
    )
    op.execute(f"""CREATE POLICY revision_author ON reasonai_platform.blog_revisions AS RESTRICTIVE
        FOR INSERT TO reasonai_api WITH CHECK (author_id={ACTOR})""")
    grant(
        "blog_feed_placements",
        "SELECT, INSERT, UPDATE, DELETE",
        """EXISTS (
        SELECT FROM reasonai_platform.blog_owner)""",
    )
    op.execute("""CREATE POLICY read_placement ON reasonai_platform.blog_feed_placements
        FOR SELECT TO reasonai_api USING (true)""")
    grant("event_outbox", "INSERT", f"{ACTOR} IS NOT NULL AND processed_at IS NULL")
    for table in ("employers", "job_skills", "topic_aliases", "topic_edges"):
        grant(table, "SELECT", "true")
    grant("job_sources", "SELECT", "permission_status='approved' AND enabled")
    grant(
        "job_postings",
        "SELECT",
        "status <> 'unverified' AND EXISTS (SELECT FROM reasonai_platform.job_sources s WHERE s.id=source_id)",
    )

    # Read only the prepared news and the current learner's preferences. Existing
    # policies and grants remain unchanged for every pre-existing client role.
    for table in (
        "knowledge_stories",
        "knowledge_sources",
        "knowledge_story_topics",
        "user_story_state",
        "user_knowledge_preferences",
        "user_knowledge_topics",
        "user_knowledge_sources",
    ):
        rule = OWN if table.startswith("user_") else "true"
        op.execute(f"GRANT SELECT ON public.{table} TO reasonai_api")
        op.execute(
            f"CREATE POLICY platform_read ON public.{table} FOR SELECT TO reasonai_api USING ({rule})"
        )
    op.execute("GRANT SELECT ON public.topics,public.domains TO reasonai_api,reasonai_worker")
    grant("job_sources", "SELECT, UPDATE(last_successful_sync_at)", "true", worker=True)
    grant("job_import_runs", "SELECT, INSERT, UPDATE", "true", worker=True)
    grant("job_postings", "SELECT, INSERT, UPDATE", "true", worker=True)
    grant("job_skills", "SELECT, INSERT, DELETE", "true", worker=True)
    grant("event_outbox", "SELECT, INSERT, UPDATE", "true", worker=True)
    grant("notifications", "SELECT, INSERT, DELETE", "true", worker=True)
    grant("delivery_attempts", "SELECT, INSERT", "true", worker=True)
    for table in (
        "notification_preferences",
        "saved_searches",
        "blog_posts",
        "topic_aliases",
        "employers",
        "applications",
        "application_events",
    ):
        grant(table, "SELECT", "true", worker=True)


def downgrade() -> None:
    raise RuntimeError("Disable platform features and retain user data. Forward migrations only.")

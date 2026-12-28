"""Add isolated data contracts for the next ReasonAI platform.

Revision ID: 20261229_0021
Revises: 20260929_0020

There are no backfills, changes to DSA, or client-facing grants. Existing
public catalog, profiles, conversations and Knowledge stories stay canonical.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "20261229_0021"
down_revision: str | None = "20260929_0020"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Qualified names avoid relying on a mutable search_path.
STATEMENTS = (
    """CREATE SCHEMA reasonai_platform""",
    """CREATE TABLE reasonai_platform.career_preferences (
        profile_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
        target_roles text[] NOT NULL DEFAULT '{}',
        preferred_locations text[] NOT NULL DEFAULT '{}',
        work_modes text[] NOT NULL DEFAULT '{}',
        personalization_enabled boolean NOT NULL DEFAULT true,
        updated_at timestamptz NOT NULL DEFAULT now(),
        CHECK (cardinality(target_roles) <= 25),
        CHECK (cardinality(preferred_locations) <= 50),
        CHECK (work_modes <@ ARRAY['remote','hybrid','onsite']::text[])
    )""",
    """CREATE TABLE reasonai_platform.resume_versions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        profile_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
        version_number integer NOT NULL CHECK (version_number > 0),
        storage_key text NOT NULL UNIQUE CHECK (length(storage_key) BETWEEN 1 AND 1024),
        sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
        media_type text NOT NULL,
        extraction_status text NOT NULL DEFAULT 'pending'
            CHECK (extraction_status IN ('pending','ready','failed')),
        suggested_fields jsonb NOT NULL DEFAULT '{}'
            CHECK (jsonb_typeof(suggested_fields) = 'object'),
        confirmed_fields jsonb NOT NULL DEFAULT '{}'
            CHECK (jsonb_typeof(confirmed_fields) = 'object'),
        confirmed_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (profile_id, version_number),
        UNIQUE (profile_id, id)
    )""",
    """CREATE TABLE reasonai_platform.active_resumes (
        profile_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
        resume_id uuid NOT NULL,
        FOREIGN KEY (profile_id, resume_id)
            REFERENCES reasonai_platform.resume_versions(profile_id, id) ON DELETE CASCADE
    )""",
    """CREATE TABLE reasonai_platform.topic_edges (
        source_topic_id uuid NOT NULL REFERENCES public.topics(id) ON DELETE CASCADE,
        target_topic_id uuid NOT NULL REFERENCES public.topics(id) ON DELETE CASCADE,
        relation_type text NOT NULL CHECK (
            relation_type IN ('prerequisite','related','part_of','applies_to')
        ),
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (source_topic_id, target_topic_id, relation_type),
        CHECK (source_topic_id <> target_topic_id)
    )""",
    """CREATE TABLE reasonai_platform.topic_aliases (
        topic_id uuid NOT NULL REFERENCES public.topics(id) ON DELETE CASCADE,
        alias text NOT NULL CHECK (length(trim(alias)) BETWEEN 1 AND 200),
        PRIMARY KEY (topic_id, alias)
    )""",
    """CREATE TABLE reasonai_platform.skill_evidence (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        profile_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
        topic_id uuid NOT NULL REFERENCES public.topics(id) ON DELETE CASCADE,
        evidence_kind text NOT NULL CHECK (evidence_kind IN (
            'exposure','practice','verified_execution','design_review',
            'interview','user_confirmed'
        )),
        source_namespace text NOT NULL CHECK (length(trim(source_namespace)) > 0),
        source_ref text NOT NULL CHECK (length(trim(source_ref)) BETWEEN 1 AND 500),
        content_item_id uuid REFERENCES public.content_items(id) ON DELETE SET NULL,
        occurred_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (profile_id, topic_id, evidence_kind, source_namespace, source_ref)
    )""",
    """CREATE TABLE reasonai_platform.employers (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
        name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 300),
        official_url text,
        created_at timestamptz NOT NULL DEFAULT now()
    )""",
    """CREATE TABLE reasonai_platform.job_sources (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        employer_id uuid NOT NULL REFERENCES reasonai_platform.employers(id) ON DELETE RESTRICT,
        connector text NOT NULL,
        external_board_key text NOT NULL,
        attribution_url text NOT NULL,
        permission_status text NOT NULL DEFAULT 'pending'
            CHECK (permission_status IN ('pending','approved','suspended')),
        enabled boolean NOT NULL DEFAULT false,
        last_successful_sync_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (connector, external_board_key),
        CHECK (NOT enabled OR permission_status = 'approved')
    )""",
    """CREATE TABLE reasonai_platform.job_import_runs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        source_id uuid NOT NULL REFERENCES reasonai_platform.job_sources(id) ON DELETE RESTRICT,
        status text NOT NULL DEFAULT 'running'
            CHECK (status IN ('running','succeeded','failed','partial')),
        started_at timestamptz NOT NULL DEFAULT now(),
        finished_at timestamptz,
        complete_snapshot boolean NOT NULL DEFAULT false,
        seen_count integer NOT NULL DEFAULT 0 CHECK (seen_count >= 0),
        CHECK (NOT complete_snapshot OR status = 'succeeded'),
        CHECK ((status = 'running') = (finished_at IS NULL))
    )""",
    """CREATE TABLE reasonai_platform.job_postings (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        source_id uuid NOT NULL REFERENCES reasonai_platform.job_sources(id) ON DELETE RESTRICT,
        external_id text NOT NULL CHECK (length(trim(external_id)) > 0),
        title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 500),
        description text NOT NULL,
        location_text text,
        eligible_countries text[] NOT NULL DEFAULT '{}',
        work_mode text CHECK (work_mode IN ('remote','hybrid','onsite')),
        seniority text,
        source_url text NOT NULL,
        application_url text NOT NULL,
        source_published_at timestamptz,
        first_seen_at timestamptz NOT NULL DEFAULT now(),
        last_seen_at timestamptz NOT NULL DEFAULT now(),
        last_verified_at timestamptz,
        status text NOT NULL DEFAULT 'unverified'
            CHECK (status IN ('unverified','open','missing','closed')),
        UNIQUE (source_id, external_id),
        CHECK (last_seen_at >= first_seen_at),
        CHECK (status <> 'open' OR last_verified_at IS NOT NULL),
        CHECK (source_url ~ '^https://' AND application_url ~ '^https://')
    )""",
    """CREATE TABLE reasonai_platform.job_skills (
        job_id uuid NOT NULL REFERENCES reasonai_platform.job_postings(id) ON DELETE CASCADE,
        topic_id uuid NOT NULL REFERENCES public.topics(id) ON DELETE RESTRICT,
        requirement text NOT NULL CHECK (requirement IN ('required','preferred','mentioned')),
        PRIMARY KEY (job_id, topic_id)
    )""",
    """CREATE TABLE reasonai_platform.saved_jobs (
        profile_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
        job_id uuid NOT NULL REFERENCES reasonai_platform.job_postings(id) ON DELETE RESTRICT,
        saved_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (profile_id, job_id)
    )""",
    """CREATE TABLE reasonai_platform.saved_searches (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        profile_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
        name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 150),
        filters jsonb NOT NULL CHECK (jsonb_typeof(filters) = 'object'),
        alerts_enabled boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now()
    )""",
    """CREATE TABLE reasonai_platform.applications (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        profile_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
        job_id uuid NOT NULL REFERENCES reasonai_platform.job_postings(id) ON DELETE RESTRICT,
        resume_id uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (id, profile_id),
        FOREIGN KEY (profile_id, resume_id)
            REFERENCES reasonai_platform.resume_versions(profile_id, id)
            ON DELETE SET NULL (resume_id)
    )""",
    """CREATE TABLE reasonai_platform.application_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        application_id uuid NOT NULL,
        profile_id uuid NOT NULL,
        event_key text NOT NULL,
        event_type text NOT NULL CHECK (event_type IN (
            'opened_employer_site','applied_self_reported','submitted_confirmed',
            'interview','offer','declined','withdrawn'
        )),
        origin text NOT NULL CHECK (origin IN ('user','employer','provider','system')),
        receipt_ref text,
        occurred_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY (application_id, profile_id)
            REFERENCES reasonai_platform.applications(id, profile_id) ON DELETE CASCADE,
        UNIQUE (application_id, event_key),
        CHECK (event_type <> 'applied_self_reported' OR origin = 'user'),
        CHECK (event_type <> 'submitted_confirmed' OR (
            origin IN ('employer','provider')
            AND receipt_ref IS NOT NULL AND length(trim(receipt_ref)) > 0
        ))
    )""",
    # Singleton owner stays unset until explicit configuration. No user, worker,
    # agent, or existing admin is automatically granted publication authority.
    """CREATE TABLE reasonai_platform.blog_owner (
        singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
        profile_id uuid NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE RESTRICT
    )""",
    """CREATE TABLE reasonai_platform.blog_posts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        owner_id uuid NOT NULL REFERENCES reasonai_platform.blog_owner(profile_id)
            ON DELETE RESTRICT,
        slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
        published_revision_id uuid,
        published_at timestamptz,
        archived_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (id, owner_id),
        CHECK ((published_revision_id IS NULL) = (published_at IS NULL)),
        CHECK (archived_at IS NULL OR published_revision_id IS NULL)
    )""",
    """CREATE TABLE reasonai_platform.blog_revisions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        post_id uuid NOT NULL,
        author_id uuid NOT NULL,
        version_number integer NOT NULL CHECK (version_number > 0),
        title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 500),
        excerpt text NOT NULL DEFAULT '',
        body_markdown text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (post_id, id),
        UNIQUE (post_id, version_number),
        FOREIGN KEY (post_id, author_id)
            REFERENCES reasonai_platform.blog_posts(id, owner_id) ON DELETE RESTRICT
    )""",
    """ALTER TABLE reasonai_platform.blog_posts ADD CONSTRAINT blog_published_revision_fk
        FOREIGN KEY (id, published_revision_id)
        REFERENCES reasonai_platform.blog_revisions(post_id, id)
        ON DELETE RESTRICT""",
    """CREATE TABLE reasonai_platform.blog_topics (
        post_id uuid NOT NULL REFERENCES reasonai_platform.blog_posts(id) ON DELETE CASCADE,
        topic_id uuid NOT NULL REFERENCES public.topics(id) ON DELETE RESTRICT,
        PRIMARY KEY (post_id, topic_id)
    )""",
    """CREATE TABLE reasonai_platform.blog_saves (
        profile_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
        post_id uuid NOT NULL REFERENCES reasonai_platform.blog_posts(id) ON DELETE RESTRICT,
        saved_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (profile_id, post_id)
    )""",
    """CREATE TABLE reasonai_platform.blog_feed_placements (
        post_id uuid PRIMARY KEY REFERENCES reasonai_platform.blog_posts(id) ON DELETE CASCADE,
        placed_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz,
        CHECK (expires_at IS NULL OR expires_at > placed_at)
    )""",
    """CREATE TABLE reasonai_platform.event_outbox (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        event_key text NOT NULL UNIQUE,
        event_type text NOT NULL,
        aggregate_id uuid NOT NULL,
        occurred_at timestamptz NOT NULL DEFAULT now(),
        available_at timestamptz NOT NULL DEFAULT now(),
        processed_at timestamptz,
        attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0)
    )""",
    """CREATE TABLE reasonai_platform.notification_preferences (
        profile_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
        category text NOT NULL CHECK (category IN (
            'jobs','applications','learning','blog','account','interviews'
        )),
        channel text NOT NULL CHECK (channel IN ('in_app','email','push')),
        enabled boolean NOT NULL DEFAULT false,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (profile_id, category, channel)
    )""",
    """CREATE TABLE reasonai_platform.notifications (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        profile_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
        event_id uuid NOT NULL REFERENCES reasonai_platform.event_outbox(id) ON DELETE RESTRICT,
        category text NOT NULL CHECK (category IN (
            'jobs','applications','learning','blog','account','interviews'
        )),
        title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 500),
        body text NOT NULL,
        target_type text NOT NULL CHECK (target_type IN (
            'job','application','lesson','blog','profile','interview'
        )),
        target_id uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        read_at timestamptz,
        UNIQUE (event_id, profile_id)
    )""",
    """CREATE TABLE reasonai_platform.delivery_attempts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        notification_id uuid NOT NULL REFERENCES reasonai_platform.notifications(id) ON DELETE CASCADE,
        channel text NOT NULL CHECK (channel IN ('in_app','email','push')),
        idempotency_key text NOT NULL UNIQUE,
        status text NOT NULL DEFAULT 'pending'
            CHECK (status IN ('pending','sending','sent','failed','uncertain','suppressed')),
        attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
        next_attempt_at timestamptz NOT NULL DEFAULT now(),
        provider_receipt text,
        UNIQUE (notification_id, channel),
        CHECK (status <> 'sent' OR channel = 'in_app' OR provider_receipt IS NOT NULL)
    )""",
    """CREATE INDEX ix_topic_edges_target ON reasonai_platform.topic_edges(target_topic_id)""",
    """CREATE INDEX ix_topic_alias_lower ON reasonai_platform.topic_aliases(lower(alias))""",
    """CREATE INDEX ix_skill_evidence_recent
        ON reasonai_platform.skill_evidence(profile_id, topic_id, occurred_at DESC)""",
    """CREATE INDEX ix_skill_evidence_topic ON reasonai_platform.skill_evidence(topic_id)""",
    """CREATE INDEX ix_skill_evidence_content ON reasonai_platform.skill_evidence(content_item_id)""",
    """CREATE INDEX ix_job_sources_employer ON reasonai_platform.job_sources(employer_id)""",
    """CREATE INDEX ix_job_import_runs_source
        ON reasonai_platform.job_import_runs(source_id, started_at DESC)""",
    """CREATE UNIQUE INDEX uq_one_running_job_import
        ON reasonai_platform.job_import_runs(source_id) WHERE status = 'running'""",
    """CREATE INDEX ix_open_jobs_recent
        ON reasonai_platform.job_postings(last_verified_at DESC, id) WHERE status = 'open'""",
    """CREATE INDEX ix_job_skills_topic ON reasonai_platform.job_skills(topic_id, job_id)""",
    """CREATE INDEX ix_saved_jobs_job ON reasonai_platform.saved_jobs(job_id)""",
    """CREATE INDEX ix_saved_searches_profile ON reasonai_platform.saved_searches(profile_id)""",
    """CREATE INDEX ix_applications_profile
        ON reasonai_platform.applications(profile_id, created_at DESC)""",
    """CREATE INDEX ix_applications_job ON reasonai_platform.applications(job_id)""",
    """CREATE INDEX ix_applications_resume ON reasonai_platform.applications(profile_id, resume_id)""",
    """CREATE INDEX ix_application_events_time
        ON reasonai_platform.application_events(application_id, occurred_at, id)""",
    """CREATE INDEX ix_blog_publication
        ON reasonai_platform.blog_posts(published_at DESC, id)
        WHERE published_revision_id IS NOT NULL AND archived_at IS NULL""",
    """CREATE INDEX ix_blog_topics_topic ON reasonai_platform.blog_topics(topic_id)""",
    """CREATE INDEX ix_blog_saves_post ON reasonai_platform.blog_saves(post_id)""",
    """CREATE INDEX ix_outbox_pending
        ON reasonai_platform.event_outbox(available_at, id) WHERE processed_at IS NULL""",
    """CREATE INDEX ix_notifications_recent
        ON reasonai_platform.notifications(profile_id, created_at DESC, id)""",
    """CREATE INDEX ix_notifications_unread
        ON reasonai_platform.notifications(profile_id, created_at DESC) WHERE read_at IS NULL""",
    """CREATE INDEX ix_deliveries_due
        ON reasonai_platform.delivery_attempts(next_attempt_at, id) WHERE status = 'pending'""",
    # Do not expose this schema through PostgREST. Explicitly remove default
    # grants and enable RLS without policies. A later backend-only role migration
    # must grant just the operations and resources actually required.
    """REVOKE ALL ON SCHEMA reasonai_platform FROM PUBLIC""",
    """REVOKE ALL ON ALL TABLES IN SCHEMA reasonai_platform FROM PUBLIC""",
    """DO $$
        DECLARE client_role text; table_name text;
        BEGIN
            FOREACH client_role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
                IF EXISTS (SELECT FROM pg_roles WHERE rolname = client_role) THEN
                    EXECUTE format('REVOKE ALL ON SCHEMA reasonai_platform FROM %I', client_role);
                    EXECUTE format(
                        'REVOKE ALL ON ALL TABLES IN SCHEMA reasonai_platform FROM %I', client_role
                    );
                END IF;
            END LOOP;
            FOR table_name IN
                SELECT tablename FROM pg_tables WHERE schemaname = 'reasonai_platform'
            LOOP
                EXECUTE format('ALTER TABLE reasonai_platform.%I ENABLE ROW LEVEL SECURITY',
                    table_name);
            END LOOP;
        END
    $$""",
)


def upgrade() -> None:
    for statement in STATEMENTS:
        op.execute(statement)


def downgrade() -> None:
    # This schema can contain career data and published articles. Removing it
    # requires a separate reviewed migration with archival and restore evidence.
    raise RuntimeError("Forward-only platform migration; disable features and preserve data.")

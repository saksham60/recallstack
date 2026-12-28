# ReasonAI platform database foundation

Status: proposed, database only. Do not deploy until recovery and compatibility
checks pass. This adds a private schema, without a backfill or production
publishing credentials. New features are disabled until backend contracts and
permissions are implemented.

## Ownership and compatibility

- Alembic owns the new `reasonai_platform` schema. Its parent revision is
  `20260929_0020`. The web Supabase migration chain continues to own DSA
  execution, certification, reports and existing agent state. Never add the
  same DDL to both chains.
- Keep auth, profiles, roles, catalog content, questions, all historical and
  current fixtures, all certificates, judgments, user history and sync records
  in place. Do not rename or delete any original table in this revision.
- New tables reference the existing profile, content and topic IDs. Topic
  edges reuse the catalog ontology; existing Knowledge news stays in the
  prepared-feed tables. A separate Blog feed placement prevents old news
  cleanup from deleting a permanent article or a save.
- Every new table has row-level security enabled without client policies.
  Schema and table grants to public client roles are revoked. No client
  or service-role access is activated by this revision. Supabase REST exposure
  must remain disabled for this schema. The subsequent backend work must
  use least-privilege scoped DB roles and verify identity for every operation.
- Blog owner configuration is a singleton linked to an existing verified
  profile. It starts empty. A migration administrator must separately bind
  the intended owner; no existing admin, editor, worker or model is given
  authority automatically. Foreign keys prevent attribution to a different
  author and prevent publishing a different post's revision. They do not
  authenticate the actual caller; before enabling any authoring endpoint,
  enforce the verified owner session in the backend and test all roles.
- An approved source is required before enabling a job importer. A provider
  receipt is required for a confirmed submission. Source URLs still need
  backend allowlists and validation; no provider connections or outbound
  deliveries are enabled by this migration.

## Required staging and recovery evidence

1. Verify which database the deployed API and web clients actually use.
   Inventory all database objects, extension versions, security, migrations,
   storage and scheduled jobs. Reconcile discrepancies between the database
   and Alembic history (including diagrams and already-provisioned Knowledge).
   Never stamp a revision just to bypass an error.
2. Make a consistent full backup, including auth and private DSA schemas,
   grants, functions, sequence state, migration history and external media
   as appropriate. Keep raw fixture answers and personal data out of the
   git repository and logs. Restore independently on an isolated database.
   Turn off all scheduled imports, notifications, real calls and application
   delivery in that environment. Check that restore credentials and
   resources are available before any production DDL.
3. On the source and restored database, run the separately maintained
   curriculum count-and-digest checker as an authorized operator. Preserve all
   original IDs, versions, case visibility, suites, certification and
   provenance. Compare original user rows and records separately; don't
   confuse ordinary new user activity with corruption. A test without data
   is useful for fresh-schema validation but is not a backup rehearsal.
4. On the isolated copy, review each pending historical Alembic revision.
   In particular, if the diagrams table is missing, establish whether another
   service or storage path owns deployed diagrams before creating a new
   canonical table. Verify the already-provisioned Knowledge schema matches
   the expected contracts. Check private grants, RLS, view security,
   validated constraints and function privileges. Resolve any differences
   using reviewed forward changes, never destructive blanket cleanup.
5. Run both a fresh-schema migration and an upgrade from the reconciled
   restored snapshot. Run the PostgreSQL integration tests, old API and
   mobile smoke tests and DSA public Run/private Submit with expected
   verdicts. Re-run the integrity checker after the staging migration.
   Confirm no hidden fixtures leave the trusted execution boundary.
6. With recovery proven and production service targets verified, schedule a
   controlled production change. Deploy compatible schema first with feature
   use off. Capture a fresh baseline immediately before and after; roll out
   only when all checks pass. Do not drop tables merely because their
   current row counts are zero.

## Validation and rollback

Existing CI runs PostgreSQL 17 migrations and integration tests. The new
integration tests cover the schema security defaults, blog owner and published
revision binding, cross-account résumé/application references, truthful
submission receipts, and event idempotency. They use synthetic data and roll
back. CI does not certify a production restore.

No destructive downgrade is supplied. If a later release fails, disable its
feature and workers and return traffic to the compatible previous app while
retaining all newly written rows. Any removal must be a separate migration,
with the impact and tested recovery assessed first.

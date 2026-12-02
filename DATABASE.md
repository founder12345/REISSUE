# REISSUE Engine database

The app uses a single PostgreSQL database. The Engine connects over direct SQL with a dedicated login. Both URLs point to the same database per environment. Supabase PostgreSQL can host these roles and tables. Keep network access private, verify TLS, and restrict Supabase's Data API to its explicitly approved surfaces.

## Isolated setup and migration

1. Start the repository's disposable PostgreSQL 17 container with `docker compose up -d --wait`. Run the following against the intended database with its migration owner. Apply the migrations before serving Engine routes.
2. Provision an Engine login with LOGIN, NOSUPERUSER, NOBYPASSRLS, NOCREATEROLE, and NOCREATEDB. Give it its own secret, with no membership in roles that own tables or bypass RLS.
3. Apply the runtime grants and set `ENGINE_DATABASE_URL` on the Next.js server. Keep `DATABASE_URL` for the existing application. Vercel Preview uses `PREVIEW_DATABASE_URL` and `PREVIEW_ENGINE_DATABASE_URL` for an isolated database, plus its own `APP_ORIGIN`.

```sh
DATABASE_URL="$REISSUE_MIGRATION_DATABASE_URL" npm run db:migrate
psql -X "$REISSUE_MIGRATION_DATABASE_URL" -v runtime_role=reissue_engine_app -f db/engine-runtime-grants.sql
```

Local integration uses a disposable database, synthetic fixture identities, the existing demo seed, and the Playwright mail receiver. For real accounts, configure the existing verified transactional sender using `MAIL_API_KEY` and `MAIL_FROM`. The new Engine endpoints require a verified account, including platform administrators. A legacy account whose email is unverified can use the existing verification workflow. Provision an administrator through the existing operator workflow and confirm the account has completed email verification before using Engine admin operations.

Migration 012 renames the product storage table to `public.product_records`. It keeps primary keys and foreign keys and creates the automatically updatable `public.products` view used by the community archive. If the legacy application has its own non-owner SQL login, grant it the previous application permissions on the new `public.products` view and remove its direct access to `public.product_records`. Put that privilege change in the same migration window. Take a backup and test the populated upgrade on staging before a promotion. Numbered migrations 012–020 are tracked by the repository's standard migration runner.

## Permissions and data use

| Access | Enforcement |
| --- | --- |
| Public catalogue | Narrow projections for explicitly authorized channels. Raw provenance, unpublished records, eligibility reasons, and cost assumptions stay in tenant tables. |
| Brand workspace | An administrator can provision a verified owner. A verified owner previously approved in the community archive can open that brand's workspace. Current Engine ownership and editor and analyst roles are checked in SQL. |
| Brand operators | Owners manage membership, archive settings and publication and approve production. Editors manage catalogue, research campaigns and reports. Analysts have read access to workspace intelligence. |
| Platform administrators | A verified administrator can provision owners and read tenant records for platform operations. Commercial review requires a reviewer outside that workspace. |
| Consumer requests | Each consumer can read, correct, withdraw, and export their own records. Brand APIs receive thresholded aggregates. Rows contain account IDs and are stored apart from emails and other profile information. |
| Cross-brand use | There is no cross-brand benchmark endpoint or permitted-use grant. Each workspace receives aggregate data for its authorized catalogue only. |

The migration owner owns the projections and the narrowly scoped database functions. The runtime verifies that its login has neither ownership nor an RLS bypass path. The app establishes the verified actor in a transaction-local setting using the checked session. Treat both SQL credentials as server secrets. Invite tokens are returned once and stored hashed, tied to the recipient email hash and a live owner. The grant script lists individual runtime permissions.

Consumer data correction is available while the signal's collection channel is active. The existing rights workflow handles further correction requests. Account export includes active Engine signals when the Engine is configured. Account deletion cascades to signals and memberships and removes matching recipient invitations. Withdrawal and retention update the transactional unique-product totals in the same write.

Run `npm run db:maintenance` in preview mode to see eligible counts. Set `ENGINE_DEMAND_RETENTION_DAYS` to an approved policy before enabling that deletion. `npm run db:maintenance -- --apply` also prunes invitation records more than 30 days past expiry. Run maintenance with the migration or separately authorized maintenance login. Audit events record actor, target, time and decisions. Keep consumer identifiers and credentials out of evidence text and audit notes.


## Phase 02 data and rollout

- Migration 018 adds exact release dates, normalized product uniqueness and commercial expense evidence. Before upgrading a populated environment, check for engine-managed records whose folded names and models differ only in punctuation or spacing. The unique index rejects unresolved duplicates. Publication approval covers the stored content and evidence. The database requires withdrawal before material updates. Outcome review excludes the original reporter as well as current members of the reporting tenant.
- Migration 019 backfills one earliest active observation per account and scope, and rolls it into daily, acquisition, price and preference buckets. It serializes same-account writes within a brand. Backfill holds a write lock on demand while triggers activate. Schedule and measure that lock for the intended database size. The migration and application do not use general-purpose consumer profiling.
- Migration 020 centralizes the allowed lifecycle transitions and allows an `R5` product to move to `RX` when a new exclusion is recorded. Reapply the runtime grants script after all three migrations.
- Private rollup lineage consists of verified requests, the existing declared acquisition channel and the request timestamps and preference fields. Runtime access is through scoped, thresholded functions. Corrections, withdrawals, retention and profile erasure reconcile the first observation and bucket counts in the same transaction. Small-cell suppression applies to each disclosed query result. Independent privacy review is required before broader sharing or unrestricted repeated reporting.
- Commercial reports record a brand-supplied source, reporting period, expense coverage and reviewer evidence. These records are available within the authorized workspace and for permitted platform review. Commercial reuse, transfer and cross-brand analyses require separate approvals.

Set `TEST_ENGINE_SQL_DATABASE_URL` to a disposable, migrated and seeded local database to include the lifecycle matrix and rollup integration tests in `npm test`. These fixtures roll back after each test.

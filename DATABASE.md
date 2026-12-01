# Database

Use the repository's `db/` migrations in order via `npm run db:migrate`. Start an isolated PostgreSQL 17 database with Docker Compose. Use synthetic fixtures only. The migration role owns the schema, and the application Engine connects as a separate login with no schema ownership or RLS bypass. The runtime provisioning procedure and grant matrix accompany the Engine migration.

Product and category identifiers come from the shared catalogue. New brand-managed content has an explicit provenance record and starts private. Engine data is grouped by brand and protected by PostgreSQL RLS. Consumer signals reference account IDs separately from the account email and other identity fields. Brand intelligence APIs return aggregates. Account erasure removes identifiable signals through foreign keys.

# REISSUE Engine

One Next.js application and PostgreSQL database serve REISSUE Discover, brand archives, and authenticated workspaces. The [existing architecture](docs/architecture.md) covers the community archive. The Engine reuses its accounts, brand identity, product identity, categories, migrations, and transaction pool. A compatibility projection keeps the existing community archive and its search index independent of Engine publication decisions.

- `lib/engine` owns versioned contracts, queries, domain rules, and deterministic scenario calculations.
- `app/api/v1` is the HTTP boundary. Existing account verification and session cookies identify actors.
- `db/` holds ordered migrations. The Engine schema stores private brand decisions, consumer signals, and approved public projections.
- `/api/v1/catalogue` and `/api/v1/archives/:slug` deliver explicitly authorized Engine entries. An embedded integration can link to the hosted flow and preserve the declared source. Cross-domain session sharing requires a later interface.

The repository already uses PostgreSQL and verified email accounts. Supabase PostgreSQL can host the database through the existing direct SQL connection model. Introducing Supabase Auth would require an account and session migration. This work preserves existing accounts and session cookies.

# REISSUE Engine delivery

| Stage | Status |
| --- | --- |
| Foundation | Audited `main` at `175f151`. Kept the existing Next.js app, PostgreSQL, verified email and sessions. Established versioned contracts on a dedicated backend branch. |
| Core | Approved-owner onboarding, administrator provisioning, invitations, workspace roles, catalogue provenance, lifecycle and channel-specific publication. |
| Demand | Verified, idempotent collection, correction and withdrawal, public catalogue and archive APIs, declared channel attribution, and account erasure. |
| Intelligence | Thresholded demand reports, indexed and incremental aggregates, versioned opportunities, three scenario calculations and JSON or CSV export. |
| Campaigns and outcomes | Audited campaign states, immutable live terms, optional scenario snapshots, commercial outcome reporting and independent review. |
| Integration | API contracts and examples available for Claude Code. Production screen integration and hosted staging acceptance are pending. |

## Quality gates

| Gate | Result | Evidence |
| --- | --- | --- |
| PostgreSQL migration | PASS | Migrations 012–017 applied on a fresh PostgreSQL 17 database and over a populated 011 database. Reapply succeeded. Upgrade preserved all six seeded records and search index entries. |
| Auth, tenant isolation and privacy | PASS | Verified sessions, owner controls, membership, private publication, restricted SQL role, direct cross-tenant read denial, consumer-only signal access, corrections, throttling and erasure. All ten Engine tables have RLS. No Engine function grants execution to PUBLIC. |
| Unit, finance and validation | PASS | Eight tests. |
| Production-build API and browser regression | PASS | All 16 Playwright tests. Corrected three legacy queries for explicit grouping over the catalogue view and reran the complete suite. |
| Lint, TypeScript and production build | PASS | All commands exited successfully. |
| Runtime dependency audit | PASS | npm audit reported zero known production dependency vulnerabilities at test time. |
| Seeded search relevance | PASS | 126 of 126 expected results. |
| Loaded search and performance | PASS | With 100,000 synthetic rows added, all 14 scale-specific relevance assertions passed. The 126-request workload measured 110.4 ms p95 against a 300 ms limit. The report still shows matches against the six-product answer key for comparison. |
| Vercel deployment | PAUSED | `vercel.json` disables automatic Git deployments. The draft stays on the backend branch for local verification. |
| Hosted configuration, mail and independent review | NOT VERIFIED | Validate actual grants and TLS, transactional delivery, privacy, and performance in an isolated hosted staging environment. |
| Production frontend integration | NOT VERIFIED | Claude Code can integrate the versioned contracts with Discover, brand archives and dashboard screens. |

Before an authorized pilot, connect the frontend to the Engine, provision the isolated hosted database roles and mail configuration, and complete security and legal review. Confirm brand authorization and evidence retention policy before using real data. Embedded partners use hosted links. Attribution captures the declared channel and supports further evidence collection for first-touch discovery. A workflow for adopting existing community products into tenant-managed entries requires separate catalogue review.

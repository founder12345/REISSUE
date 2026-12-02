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

## Phase 02 core intelligence

### Phase 01 audit

| Classification | Findings at `efb42ec` |
| --- | --- |
| COMPLETE | Workspace access, verified sessions and requests, duplicate and concurrent request handling, erasure, catalogue channels, campaign states and basic scenario calculation. Baseline lint, TypeScript, build, 8 unit tests and 16 end-to-end tests passed. |
| INCOMPLETE | Product release precision, normalization, production cost outputs, commercial evidence and historical outcome comparisons. |
| BROKEN | Opportunity assessment could issue a numeric score without essential price or manufacturing evidence. Product intelligence recomputed historical request details on each read. |
| NOT IMPLEMENTED | Brand-wide distinct counts, paginated popularity, daily and monthly trend views, period growth, price-specific intent and matched-cohort conversion deltas. |

Phase 02 adds those capabilities through migrations 018–020 and the existing API. Workspace intelligence is additive. Claude Code can use the typed contracts and methodology in [API_CONTRACTS.md](API_CONTRACTS.md). Existing account, archive, demand and campaign workflows use the same routes. The Vercel Git deployment pause applies to the dedicated Phase 02 branch.

### Verification

| Quality gate | Result |
| --- | --- |
| Migrations and backfill | PASS. Fresh PostgreSQL 17 migration, populated Phase 01 upgrade, migration rerun and restricted grants. Existing requests and their brand, product and campaign projections reconciled. |
| Lifecycle, analytics and finance | PASS. 12 unit and database tests, including all 49 lifecycle pairs and aggregate reconciliation after correction, withdrawal and erasure. |
| API, browser, auth and security | PASS. 16 Playwright tests. All 12 Engine tables use RLS. No Engine function grants execution to PUBLIC. The runtime cannot read internal observation or aggregate tables directly. |
| Lint, TypeScript and production build | PASS. |
| Production dependency audit | PASS. Zero known vulnerabilities reported at test time. |
| Search and synthetic performance | PASS. 126 seeded and 14 loaded relevance checks. With 100,000 synthetic catalogue rows, p95 was 141.3 ms against a 300 ms limit. With 5,000 synthetic demand requests, 50 local reads per scope measured 36.32 ms p95 for product and 38.56 ms for brand reports. The daily bucket lookup used an index scan. |
| Hosted grants, mail, frontend and independent privacy review | NOT VERIFIED. Local tests used synthetic data and a local verifier. Hosted write contention, migration lock duration and statistical calibration need separate evidence. |

Phase 03 can start frontend integration and synthetic acceptance. Real demand collection requires the applicable legal and security reviews and authorization. Existing community product adoption and cross-domain embedded sessions require separate integration work.

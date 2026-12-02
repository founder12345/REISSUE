# REISSUE Engine API v1

The Next.js app uses same-origin JSON requests with the existing HTTP-only session cookie. Set `Content-Type: application/json` on JSON writes. Browser mutations require the configured application origin. Anonymous catalogue responses and all authenticated responses use `Cache-Control: no-store`.

Success is `{ "data": … }`. Paginated data is `{ "items": […], "nextCursor": null }` or a non-null cursor. Pass `limit` (1–50, default 20) and `cursor` on subsequent requests with the same filters. Integer identifiers are represented as decimal strings. Campaign and invitation identifiers are UUIDs. Money uses whole minor units paired with an ISO currency code. Times use UTC ISO 8601.

Error bodies are `{ "error": { "code": "INVALID_INPUT", "message": "…" } }`. Statuses include 400 for invalid input, 401 for a missing session, 403 for a disallowed operation, 404 for an unavailable resource, 409 for conflicting state, 413 for a large request, 429 for throttling, and 503 for temporarily unavailable infrastructure. Clients should branch on the code and use the message as presentation copy.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/catalogue?q=…` | Discover catalogue |
| GET | `/archives/:slug?q=…` | Brand identity, configuration, and archive catalogue |
| GET | `/catalogue/:productId?source=discover&campaignId=…` | Public product and optional active campaign |
| GET, POST | `/workspaces` | Workspace list, approved owner onboarding, and administrator provisioning |
| GET, PATCH | `/workspaces/:brandId` | Workspace overview and owner archive settings |
| GET | `/workspaces/:brandId/intelligence?limit=20` | Unique brand demand, trend series, and paginated product popularity |
| GET, POST | `/workspaces/:brandId/invitations` | List invitations and invite a verified-email recipient |
| DELETE | `/workspaces/:brandId/invitations/:invitationId` | Revoke a pending invitation |
| POST | `/invitations/accept` | Accept an invitation using its one-time token |
| GET | `/workspaces/:brandId/members` | Workspace membership |
| GET | `/workspaces/:brandId/audit` | Owner-only audit history |
| DELETE | `/workspaces/:brandId/members/:userId` | Owner removes a non-owner |
| GET, POST | `/workspaces/:brandId/products` | Tenant catalogue and draft creation |
| GET, PATCH | `/workspaces/:brandId/products/:productId` | Private product and editorial details |
| POST | `/workspaces/:brandId/products/:productId/lifecycle` | Audited revival decision |
| PUT | `/workspaces/:brandId/products/:productId/publication` | Explicit public channel permissions |
| GET | `/workspaces/:brandId/products/:productId/intelligence` | Aggregates, trends, and opportunity components |
| POST | `/workspaces/:brandId/products/:productId/scenarios` | Three deterministic feasibility scenarios |
| GET, POST | `/workspaces/:brandId/campaigns` | Campaign list, full-run outcome history, and draft creation |
| GET, PATCH | `/workspaces/:brandId/campaigns/:campaignId` | Campaign details and draft editing |
| POST | `/workspaces/:brandId/campaigns/:campaignId/lifecycle` | Audited campaign transition |
| GET, POST | `/workspaces/:brandId/campaigns/:campaignId/outcomes` | Outcome history and reporting |
| POST | `/workspaces/:brandId/campaigns/:campaignId/outcomes/:outcomeId/review` | Administrator evidence review |
| GET | `/workspaces/:brandId/export?format=json` | Paginated aggregate JSON or CSV |
| GET | `/demand` | Consumer-owned active signals |
| PUT, PATCH, DELETE | `/demand/:productId` | Submit, correct, or withdraw the current consumer's signal |

Paths are relative to `/api/v1`. The Zod schemas, `EngineInputs`, and response types in `lib/engine/contracts.ts` specify validation and JSON shapes. Use `ApiResult<T>` and `ApiPage<T>` for envelopes. The frontend should keep lifecycle and publication controls independent and display both explicitly.

A consumer with a verified session can submit a preference for a published product.

```ts
await fetch('/api/v1/demand/42', {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ source: 'discover', willingnessMinor: 7900, currency: 'EUR', purchaseIntent: 'likely' }),
});
```

Repeated submission of the same product and campaign preserves its first channel and original submission time. Only the authenticated consumer can read or withdraw their own entry. Use the existing account registration and verification flow first. Source records the declared entry channel, validated against product publication permissions. Archive or embedded requests include `brandSlug`. Campaign submissions include `campaignId` in the body. For correction and withdrawal of a campaign signal, set `?campaignId=…`. A correction replaces the optional preferences and preserves the original source and timestamp. Use a hosted deep link for embedded partners during the pilot.

## Workspace and campaign integration

- A verified brand owner with approved community archive membership opens a workspace with `{brandId}`. A verified platform administrator can provision a workspace with `{brandId, ownerEmail}`. Existing workspaces use the invitation flow.
- An owner issues a token to the intended email and shares it privately. The invitation is bound to the verified recipient, expires in seven days, and is consumed on acceptance. Use a POST body for the token and keep it out of query strings, telemetry and logs.
- Public imagery uses the authorized HTTPS URL. Serve it from the origin allowed by the current image policy or coordinate an approved origin with the frontend owner.
- The publication operation accepts independent archive, Discover and embedded permissions and records evidence. An editorial edit clears the previous authorization. An active or paused campaign must close before product details can change.
- An `R2` product with an authorized channel can run a campaign. Pause the campaign before confirming `R3` and then `R4`. Closing with a production decision requires `R4` and owner authorization. An independently reviewed outcome with positive production and sales supports `R5`.
- CSV exports put the next cursor in `X-Next-Cursor`. JSON uses the pagination envelope. The brand export contains product-level totals and confidence labels.

## Phase 02 contract additions

- Product records accept optional `releaseDate` and `history`. An exact date establishes the year. Omitted fields on edits preserve stored values. An explicit null clears the corresponding field. Editing material content or provenance clears publication approvals in the same transaction. `unresolved_regulatory` is an eligibility exclusion. A reissued product can enter `RX` when a new exclusion is recorded.
- `GET /workspaces/:brandId/intelligence?limit=10` returns `WorkspaceIntelligence` with `brandId`, `demand` and `popularity: { items, nextCursor }`. For example, a ranked item can be `{"productId":"42","name":"Example product","lifecycle":"R2","verifiedRequests":12}`. Follow the cursor with the same filters. An undisclosed count is null and shares a ranking bucket with empty counts.
- `GET /workspaces/:brandId/campaigns?productId=42` returns the existing campaign list with `latestFullRun` for each entry. Report `campaignExpensesMinor` and set `coversAllCampaignCosts: true` only when manufacturing, fixed, and other variable costs are included. Partial expenses can be stored, while expense and contribution comparisons require all costs for the full run.
- Existing routes, envelope and fields remain compatible. The opportunity response exposes `methodVersion: "2.0"`. A null score signals insufficient essential evidence or an eligibility exclusion. The deprecated `components.minimumOrderCoverage` field has zero weight. Scenario output includes `minimumOrderCoverageBps`.

## Intelligence interpretation

Product and campaign demand use unique active verified accounts. Brand demand deduplicates across products and campaigns. The earliest active signal in each scope defines timing, attribution, and preferences. Withdrawal, correction, and account erasure update the associated aggregate counts. The reported sources are declared collection channels. Archive and embedded signals contribute to brand-originated demand and Discover contributes to REISSUE-originated demand.

`trendSeries` has the last 30 UTC days, 13 UTC weeks starting on Monday, and 12 UTC months. The original `trends` key retains its weekly shape. Growth in basis points compares the last two complete 30-day UTC windows. Growth is null with a zero prior period or a suppressed count. A null sample size indicates suppressed demand of one to four accounts. Zero denotes an empty scope. Reported positive buckets and their nonzero complements require at least five accounts. A date or preference category can be absent, and the total can exceed the sum of disclosed buckets.

Price bands use 500 minor-unit intervals per currency. `priceSpecificIntent` requires a stated price and a likely or very likely intent. Only matching currency bands with a lower edge at or above the campaign price contribute to opportunity scoring. Evidence labels distinguish passive community interest, verified requests, stated intent, and recorded commercial outcomes.

### Opportunity methodology 2.0

| Component | Weight | Normalization |
| --- | ---: | --- |
| Verified demand | 30% | Disclosed requests divided by 100 |
| Price-specific intent | 25% | Qualifying disclosed requests divided by disclosed verified requests |
| Manufacturing feasibility | 20% | Confirmed receives full credit and possible receives half |
| Commercial contribution | 15% | Projected contribution margin divided by a 20% target |
| Demand momentum | 10% | Positive difference across the two 30-day windows divided by 50 |

Each component ratio is capped at one and floored at zero. Commercial contribution models a provisional 25% conversion against the qualifying stated-intent cohort, with disclosed brand costs and minimum order quantity. The response provides assumptions, missing information, evidence quality and the next validation action. No score is issued without eligibility, disclosed demand and intent, and the minimum feasibility and cost inputs. An unavailable growth window contributes zero with an incomplete-evidence indicator. The versioned score prioritizes validation work.

Production scenarios use integer minor units and basis points. The default basis is the disclosed verified sample. Set `assumedRequests` for a stated scenario basis. Outputs include estimated revenue, variable and total expenses, contribution, inventory exposure, and the percentage of MOQ covered by projected sales. A campaign can snapshot these assumptions at closure.

Outcome reports label brand-reported and independently verified results and identify their reporting period. Sell-through uses units sold divided by units manufactured, with returns shown separately. Observed conversion requires a reviewed matched cohort bounded by the campaign closing sample. The conversion difference additionally requires an observed snapshot basis covering that same full-run closing cohort. Full-run monetary comparisons use the campaign currency and keep partial expenses visible as reported data.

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
| GET, POST | `/workspaces/:brandId/campaigns` | Campaign list and draft creation |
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

## Intelligence interpretation

Product intelligence counts unique verified accounts among active signals. Where an account has multiple signals for a product, its first active signal supplies timing, source and preferences for product aggregates. A scoped campaign view counts the selected campaign's requests. A null sample size means one to four requests were suppressed. Zero is an empty sample. Trend and distribution buckets require at least five responses and apply an additional complement check. Categories and windows with fewer observations can be absent, so totals and visible buckets can differ. These controls limit exposure in small samples. Repeated comparisons still call for an independent privacy review before a wider launch.

The opportunity score is a versioned prioritization heuristic. Its response includes weighted components and the price, demand and cost assumptions. Manufacturing evidence and exclusions appear explicitly. Price bands use 500 minor-unit intervals within each currency, and the model only includes bands whose lower edge meets the proposed price. Direct attribution reports the validated collection channel. First-touch discovery and independently measured conversion require additional evidence.

Production scenarios use integer minor units and basis points. By default they use the disclosed verified sample. Set `assumedRequests` for a stated scenario basis. A campaign can snapshot these assumptions at closure. Outcome reports explicitly identify their period, verification status, and whether they cover the full production run. Sell-through uses reported units sold divided by units manufactured with returns reported separately. Observed conversion requires an independently reviewed, matched cohort whose size fits the verified campaign sample at close. Comparisons to the scenario require a report covering the full run.

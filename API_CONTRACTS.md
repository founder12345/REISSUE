# REISSUE Engine API v1

The Next.js app uses same-origin JSON requests with the existing HTTP-only session cookie. Set `Content-Type: application/json` on JSON writes. Browser mutations require the configured application origin. Anonymous catalogue responses and all authenticated responses use `Cache-Control: no-store`.

Success is `{ "data": … }`. Paginated data is `{ "items": […], "nextCursor": null }` or a non-null cursor. Pass `limit` (1–50, default 20) and `cursor` on subsequent requests with the same filters. Integer identifiers are represented as decimal strings. Campaign and invitation identifiers are UUIDs. Money uses whole minor units paired with an ISO currency code. Times use UTC ISO 8601.

Error bodies are `{ "error": { "code": "INVALID_INPUT", "message": "…" } }`. Statuses include 400 for invalid input, 401 for a missing session, 403 for a disallowed operation, 404 for an unavailable resource, 409 for conflicting state, 413 for a large request, 429 for throttling, and 503 for temporarily unavailable infrastructure. Clients should branch on the code and use the message as presentation copy.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/catalogue?q=…` | Discover catalogue |
| GET | `/archives/:slug?q=…` | Brand identity, configuration, and archive catalogue |
| GET | `/catalogue/:productId?source=discover&campaignId=…` | Public product and optional active campaign |
| GET, POST | `/workspaces` | Workspace list and administrator provisioning |
| GET, PATCH | `/workspaces/:brandId` | Workspace overview and owner archive settings |
| GET, POST | `/workspaces/:brandId/invitations` | List invitations and invite a verified-email recipient |
| DELETE | `/workspaces/:brandId/invitations/:invitationId` | Revoke a pending invitation |
| POST | `/invitations/accept` | Accept an invitation using its one-time token |
| GET | `/workspaces/:brandId/members` | Workspace membership |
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
| PUT, DELETE | `/demand/:productId` | Submit or withdraw the current consumer's signal |

Paths are relative to `/api/v1`. The Zod schemas and inferred input types in `lib/engine/contracts.ts` specify validation and request shapes. The frontend should keep lifecycle and publication controls independent and display both explicitly.

Example request to register a verified preference for a published product:

```ts
await fetch('/api/v1/demand/42', {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ source: 'discover', willingnessMinor: 7900, currency: 'EUR', purchaseIntent: 'likely' }),
});
```

Repeated submission of the same product and campaign preserves its first channel and original submission time. Only the authenticated consumer can read or withdraw their own entry. Use the existing account registration and verification flow first. Source records the validated entry channel selected by the caller. It establishes neither first-touch identity nor a purchase. Archive or embedded requests include the corresponding `brandSlug`; campaign requests include `campaignId`.

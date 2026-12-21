# Hey! Agent — HubSpot integration (Phase 0)

Everything here was checked against developers.hubspot.com on 2026-11-28 via the HubSpot developer docs tools. Items marked **[VERIFY]** are not yet confirmed and must be checked before implementation.

## 1. Project structure (verified)

- `hsproject.json` at root with `srcDir` and `platformVersion`; all features under `src/app/`.
- `app/app-hsmeta.json` (type `app`): `distribution: "marketplace"`, `auth.type: "oauth"`, `redirectUrls` (HTTPS, max 20, `http://localhost` allowed for testing), `requiredScopes`, `optionalScopes`, `conditionallyRequiredScopes`, `permittedUrls.fetch`.
- Feature folders: `cards/`, `pages/` (App Home), `settings/`, `webhooks/`, `functions/` etc., each with `*-hsmeta.json`.
- Generate with `hs project create` / `hs project add` (CLI ≥ 7.6.0). **Never hand-write config filenames.** Use `get-feature-config-schema` before editing any hsmeta.
- UIDs are permanent identifiers: choose once.

## 2. Scopes (initial)

- Required: `crm.objects.contacts.read`, `crm.objects.contacts.write`.
- Property creation uses `crm.schemas.contacts.read/write` (appear in the property API's security list). Proposed as **optional** so installs succeed without them and we fall back to mapping existing properties. **[VERIFY]** against the scopes reference and Marketplace "all scopes must be used" rule.
- Avoid Sensitive Data scopes: they disable `hubspot.fetch()` in app cards.

## 3. OAuth installation architecture

Endpoints: authorize `https://app.hubspot.com/oauth/authorize`; token `POST https://api.hubspot.com/oauth/2026-09/token` (form body: grant_type, client_id, client_secret, code, redirect_uri). Access token lifetime 30 min; refresh via `grant_type=refresh_token`; introspect at `/oauth/2026-09/token/introspect` (returns `hub_id`, `hub_domain`, scopes). Token response includes `hub_id` ⇒ portal ID.

### Flow A — initiated from Hey! Agent (has state)

1. Admin clicks Connect → API creates `OAuthState` (32 random bytes, hashed at rest, 10 min TTL, bound to user+tenant), redirects to HubSpot with `state`.
2. Callback: validate state exists, unexpired, unconsumed, user session matches; consume atomically.
3. Exchange code; read `hub_id`; introspect to confirm scopes.
4. If `portal_id` already ACTIVE for another tenant → refuse with clear message (never silently steal).
5. Encrypt tokens, upsert installation, audit-log, enqueue property-discovery job.

### Flow B — initiated from HubSpot Marketplace (no state) **[important limitation]**

Docs: marketplace-initiated installs arrive at the selected redirect URL with `code`, `returnUrl`, `step=finalize`, and no `state` we issued. Requirements: exchange code, store config, **redirect to `returnUrl`** (else infinite login loop), and allow HubSpot to frame the endpoint (`frame-ancestors 'self' https://app.hubspot.com https://app-eu1.hubspot.com`).
Our design:

1. Exchange code immediately (it is short-lived), encrypt tokens into `PendingInstallation` (no tenant yet), redirect to `returnUrl`.
2. In HubSpot, App Home (signed `hubspot.fetch`) shows "Finish setup", linking to `app.heyagent…/connect/claim?token=<one-time>`.
3. Admin signs in / registers → claim attaches the pending installation to their tenant. Unclaimed pending rows expire (e.g. 24h) and tokens are purged.
   **Decided:** HubSpot OAuth only (no partner sign-in). The claim step above is the way a Marketplace install gets tied to a tenant.

### Disconnect / uninstall

- Disconnect from Hey! Agent: call `DELETE https://api.hubapi.com/appinstalls/2026-09/external-install` with the access token (required by certification; demo video needed), then wipe credentials, mark DISCONNECTED.
- Uninstall from HubSpot: the webhooks journal API offers `APP_LIFECYCLE_EVENT` subscriptions (install `4-1909196`, uninstall `4-1916193`) using a `client_credentials` token. Classic webhook subscriptions in the project have no uninstall type that I could confirm. **[VERIFY]** journal vs. project-config delivery; fallback: treat `invalid_grant` on refresh as REVOKED plus a daily introspection reconcile.
- Reconnect: new installation row; old row retained as history, tokens wiped.

### Implementation status (Phase 7)

Flows A and B, claim, disconnect and token refresh are implemented and tested against an in-process
fake HubSpot (`apps/api/src/test/fake-hubspot.ts`, `hubspot.int.test.ts`, 38 tests).
Differences from the sketch above:

- The state is bound to the starting **session** (login-CSRF defence); the callback must run in that
  browser session. For local testing, tunnel the **web** dev server (5173) so the cookie and API share
  an origin; see `.env.example`.
- The claim token is delivered in a URL **fragment** (`/app/hubspot#claim=...`), read once by the page
  and removed from the address bar. App Home delivery (`reissueClaimToken`) arrives in Phase 9.
- Scopes are checked after exchange (`crm.objects.contacts.read` and `.write` required).
- **[VERIFY]** Marketplace-initiated install parameters (`returnUrl`, `step=finalize`) and the
  `appinstalls/2026-09/external-install` uninstall call come from Phase 0 research; the HubSpot docs
  tool was unreachable in Phase 7, so re-check them against the docs before Marketplace submission.

## 4. Token handling

- AES-256-GCM envelope encryption: per-credential data key wrapped by a KMS key; `enc_key_id` allows rotation; ciphertext + nonce + tag stored.
- Refresh proactively (~5 min before expiry) using a per-installation Redis lock + DB `refresh_lock_version` so concurrent jobs never double-refresh. Persist the new tokens before using them.
- No token ever reaches the browser, logs or API responses. Logger redaction list includes `access_token`, `refresh_token`, `client_secret`, `authorization`.
- Client secret rotation: app supports two secrets during rotation for webhook verification (try current then previous). **[VERIFY]** HubSpot secret-rotation mechanics.

## 5. CRM sync (Hey! Agent → HubSpot)

Pipeline: API saves Lead (+ SyncJob, same transaction) → enqueue BullMQ `hubspot-sync` job `{tenantId, leadId, jobId}` with `jobId = idempotency key`.

Worker steps: load installation by tenant (never by payload portal) → ensure fresh token → load mappings → build payload (only mapped, enabled fields; `IF_EMPTY` policy honored by reading the existing contact first) → if `hubspot_contact_id` known: PATCH `/crm/objects/2026-09/contacts/{id}`; else upsert by unique `hey_agent_lead_id` via `/crm/objects/2026-09/contacts/batch/upsert` → persist contact ID, status, SyncLog.

Why not search-then-create: CRM Search is limited to **5 req/s per account** and is eventually consistent (new records may be missing), which causes duplicates.

Limits to respect: **110 requests / 10 s per installing account** for Marketplace apps (certification guidance says throttle to ≤100/10s); success rate must stay **>95%**. Implementation: per-portal token-bucket limiter in Redis; honor `Retry-After` on 429; batch where possible; skip leads that cannot be sent rather than generating guaranteed errors.

Error classes: 401 (refresh once, then retry), 429 (delay by Retry-After), 5xx/network (exponential backoff with jitter, max N attempts, then FAILED + manual retry), 400/409 (permanent: record detail, no retry), `invalid_grant` (mark installation ERROR/REVOKED, pause tenant's jobs, notify admin).

Properties: on connect, a discovery job lists contact properties and checks for `hey_agent_*` ones; creates only missing ones in a "Hey! Agent" property group (needs schema scope). Defaults: firstname, lastname, email, phone, company map to standard properties. `lead_source` — HubSpot has no standard property of that name; treated as custom/mappable (**[VERIFY]** existing lead-source-like properties, e.g. `hs_analytics_source`, are read-only). Companies and deals are out of scope.

### Implementation status (Phase 8)

Implemented in `packages/sync` (library), `apps/worker` (process) and `apps/api` (queueing + admin endpoints):

- **Flow:** creating, editing or reassigning a lead saves a `SyncJob` in the same transaction (the lead
  becomes `PENDING`), then enqueues `{tenantId, jobId}` on BullMQ queue `hubspot-sync` (BullMQ job ID =
  SyncJob ID, so duplicates are harmless). A waiting job per lead is reused, so rapid edits send once,
  with the latest data.
- **Worker:** token (refreshed under a row lock) -> per-portal rate limit -> ensure the `hey_agent_*`
  properties exist (group `heyagent`) -> build properties from the mapping -> known contact: GET only if an
  IF_EMPTY field needs it, then PATCH; no contact yet: `batch/upsert` keyed on the unique
  `hey_agent_lead_id` (a retry after a lost response cannot duplicate) -> save contact ID, `SYNCED`. A
  contact deleted in HubSpot (404) is recreated. If the lead changed during the send, a follow-up job runs.
- **Errors:** 401 refreshes once and retries; 429 waits for `Retry-After` (no attempt used); 5xx and
  timeouts retry with exponential backoff (15 s base, x2, max 30 min, +-25% jitter, 6 attempts) by parking
  the BullMQ job as delayed; other 4xx fail at once (403 `MISSING_SCOPE`, 409 `CONTACT_CONFLICT`, for
  example another contact already has that email); revoked access marks the installation REVOKED. Failed
  jobs show in the app and can be retried. A sweeper re-enqueues QUEUED jobs older than 2 minutes.
- **Mappings:** 14 fields; standard properties default to "only if empty in HubSpot", `hey_agent_*` to
  "always". Custom target properties must already exist in HubSpot.
- **Scopes:** Phase 8 adds `crm.schemas.contacts.read` and `.write` (needed to create the `hey_agent_*`
  properties). **`hubspot/project/src/app/app-hsmeta.json` changed, so it must be re-uploaded to the
  developer account, and already-connected companies must reconnect** to grant them.
- **[VERIFY]** Endpoint paths and payloads (`/crm/objects/2026-09/contacts/batch/upsert` with `idProperty`,
  `/crm/properties/2026-09/contacts` incl. `hasUniqueValue`, property groups) follow Phase 0 research and
  HubSpot's known API shapes. The HubSpot docs tool was unreachable, so confirm against the live docs and
  the real developer test account (README Phase 8 manual steps do this).
- **Not in this phase:** archiving contacts when a lead is deleted (intentionally not synced), visits on
  the contact (Phase 9 shows them via the app card), HubSpot -> Hey! Agent sync (webhooks, Phase 10).

## 6. UI extensions

- **App Home** (`pages/`) and **Contact app card** (`cards/`, `objectTypes: ["contacts"]`, location `crm.record.sidebar` or `crm.record.tab`). Legacy CRM cards are unsupported since 2025-06-16.
- Data: `hubspot.fetch()` to our API. Limits: 15 s default timeout (max 120 s), 1 MB payloads, 20 concurrent per app/account, only the `Authorization` header passes through. HubSpot appends `userId`, `portalId`, `userEmail`, `appId` to the URL and signs the request.
- Backend: verify `X-HubSpot-Signature-v3` + timestamp (reject > 5 min), then resolve `portalId → active installation → tenant`. Card payload = `{ tenantId-scoped lead by hubspot_contact_id }`; never accept portalId from anywhere but the verified URL.
- `permittedUrls.fetch` must list our API origin (HTTPS, prefix match, no wildcards).

### Implementation status (Phase 9)

Scaffolded with `hs project add --features card page` (platform 2026.09), validated with
`hs project validate`, then edited. Components in `hubspot/project/src/app/`:

- **Card** `cards/HeyAgentCard.tsx` + `card-hsmeta.json`: object type `contacts`, location
  `crm.record.sidebar`. Calls `GET /api/v1/hubspot/extension/card?objectId=<contact id>` with
  `hubspot.fetch`. Shows lead name, company, sync status, status, assigned agent, territory, next
  follow-up (overdue highlighted), the last 5 visits (outcome, date, agent; **never visit notes**) and a link to
  the lead in Hey! Agent. Empty states: contact not from Hey! Agent, account not connected, load error.
- **App Home** `pages/Pages.tsx`, `pages/HomePage.tsx` + `pages-hsmeta.json`: connected (workspace name, synced /
  waiting / failed counts, links to leads and to manage the connection), pending Marketplace install (a **Get
  setup link** button that fetches a one-time claim link) and not connected.
- **Backend** `apps/api/src/modules/hubspot-extension` (mounted outside the cookie/CSRF stack):
  `GET /card`, `GET /home`, `POST /home/claim-link`.
- **Signature check** (`packages/hubspot-client/src/signature.ts`), per HubSpot's request-validation docs:
  `base64(HMAC-SHA256(client secret, method + URI + raw body + timestamp))` from `X-HubSpot-Signature-v3` and
  `X-HubSpot-Request-Timestamp`, max age 5 minutes, constant-time compare. The URI is our configured
  `PUBLIC_API_URL` origin plus the request URL (never the Host header), with only these query escapes decoded:
  `%3A %2F %3F %40 %21 %24 %27 %28 %29 %2A %2C %3B`. The raw body bytes are kept by the JSON parser.
- **Tenant resolution:** `portalId` is read from the query only after the signature over that exact URL
  verified; then `withPortal` finds that portal's ACTIVE installation, and every data read uses
  `withTenant` for that company. Contact IDs are only unique per HubSpot account, so the lookup is always
  (company of the verified portal, contact ID); two companies that both have contact "8001" see only their own.
- **Claim link:** the Marketplace-install claim token is issued only on the signed `POST /home/claim-link`
  (never on a GET), replaces any earlier token, and is delivered in a URL fragment. **Known limitation:** any
  user who can open App Home in that HubSpot account can request it during the 24 h pending window; it is
  useless without a signed-in Hey! Agent admin, but restrict App Home access in HubSpot if that concerns you.
- **API URL:** the card and page import `API_BASE` from `config.ts` (currently the ngrok domain). It must
  also appear in `permittedUrls.fetch` in `app-hsmeta.json`; change both when the API moves.
- **[VERIFY]** Confirmed from HubSpot's docs this phase: the query parameters (`portalId`, `userId`,
  `userEmail`, `appId`), signature headers/algorithm, card locations, page config, `Link` `href` object form. Not
  confirmed: that hosted `hubspot.fetch` signs with the app client secret (implied, not stated), the body used
  for a signed GET (we sign an empty body), and whether ngrok's browser-warning page ever interferes with
  HubSpot's server-side calls (it does not for non-browser clients; a production domain avoids the question).
- **To see it in HubSpot:** upload the project, then in a contact record choose **Customize** > add the card
  from the Card library (filter **App**). The App Home page is under the app's entry in HubSpot.

## 7. Webhook verification

v3: HMAC-SHA256 of `method + uri + body + timestamp` using the client secret, base64; compare constant-time; reject timestamps older than 5 min; URI has specific percent-escapes decoded. **Use the raw body bytes**, not re-serialized JSON (HubSpot's sample uses `JSON.stringify(body)`, which can break). Webhook endpoint verifies → enqueues to `hubspot-webhooks` → returns 2xx fast. One `targetUrl` per app, so events are routed by `portalId` inside the worker.

### Implementation status (Phase 10)

- **Component:** `hubspot/project/src/app/webhooks/webhooks-hsmeta.json` (scaffolded with
  `hs project add --features webhooks`, checked with `hs project validate`): target
  `https://<API>/api/v1/hubspot/webhooks`, `legacyCrmObjects` subscriptions `contact.deletion` and `contact.merge`
  (both `active`). Needs only `crm.objects.contacts.read`, already requested. The target URL is a fixed string in
  the file: change it when the API moves, then re-upload.
- **Receive fast, process later:** the endpoint verifies the signature over the raw bytes, keeps only
  `{eventId, portalId, subscriptionType, objectId, primaryObjectId, mergedObjectIds, occurredAt}` (no property
  values), enqueues on BullMQ `hubspot-webhooks` (job ID = hash of the event IDs, so HubSpot's retry of the same
  batch is not applied twice) and answers 200. If the queue is down it answers 503 so HubSpot retries.
- **Handlers** (idempotent; company found from the portal's ACTIVE installation, then tenant RLS):
  `contact.deletion` unlinks the lead (contact ID cleared, sync status Not synced; the lead is kept and its next edit
  creates a new contact); `contact.merge` points leads at the surviving contact. Other types are ignored. Events for
  unknown or disconnected portals are dropped (still 2xx). Audited as `hubspot.contact_deleted` / `hubspot.contact_merged`.
- **Lifecycle (uninstall):** HubSpot's docs deliver app install/uninstall events only through the webhooks **journal**
  API (client-credentials token, event types `4-1909196` install / `4-1916193` uninstall), and say those APIs do not work
  with project feature components. We therefore detect uninstalls by **checking each ACTIVE connection every 6 hours**
  (and at worker start): a forced token refresh; HubSpot answers `invalid_grant` for an uninstalled/revoked app, which marks
  the installation REVOKED, deletes the credentials, cancels waiting sync jobs and audits `hubspot.revoked`. A HubSpot
  outage is not mistaken for an uninstall (only `invalid_grant` revokes). The company then sees "Access revoked" and can
  reconnect. Instant uninstall events via the journal API are a possible later improvement.
- **[VERIFY]** Not confirmed in HubSpot's docs for project webhooks: retry count/window, batch size and response timeout
  (legacy guide: up to 10 retries over 24 h, 5 s timeout, up to 100 events), whether signatures are v3 or legacy (we accept
  both), `subscriptionType` vs `eventType` field name (we accept both), and `object.deletion`/`object.merge` in
  `crmObjects` (we use `legacyCrmObjects`, which the docs list for `contact.deletion` and `contact.merge`).
- **Reports** (Phase 10, `apps/api/src/modules/reports`): see API.md. Not HubSpot-specific.

## 8. Testing the critical two-portal requirement

- CI: an in-process **fake HubSpot server** with per-portal state; two tenants, two portals; assert leads land only in their portal and credentials never cross.
- Manual/E2E: two HubSpot developer test accounts (creatable via the HubSpot dev tooling), real OAuth through a tunnel.
  The requirement is only considered met when both pass.

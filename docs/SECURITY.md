# Hey! Agent — Security & multi-tenant strategy (Phase 0)

We do not claim SOC 2, ISO 27001, GDPR certification or similar. This document describes controls we intend to build.

## 1. Tenant isolation (defense in depth)

1. **Authn**: server-side session; cookie `HttpOnly; Secure; SameSite=Lax`, `__Host-` prefix.
2. **Membership check**: tenant ID from the client is only a _selector_; middleware verifies an ACTIVE `TenantMember` row every request.
3. **Service layer**: repositories only accept a `TenantContext` object; no repository function exists without one.
4. **Database**: RLS with `FORCE`, app role without BYPASSRLS, `SET LOCAL app.tenant_id` per transaction; composite FKs prevent cross-tenant references.
5. **Jobs**: payload contains `tenantId`; worker re-derives installation/credentials from the tenant; sanity assertion that job's lead belongs to tenant.
6. **Tests**: automated cross-tenant suite (IDOR on every endpoint, RLS with missing context, job cross-contamination, credential leakage in responses/logs).

## 2. RBAC

Roles: PLATFORM_ADMIN (user flag), COMPANY_ADMIN, FIELD_AGENT. One central permission map `role → action`; agents additionally constrained by row scope (own leads, assigned territories). Deny by default. Backend-only enforcement; UI hiding is cosmetic.

## 3. Authentication

Argon2id; email verification; password reset with hashed single-use tokens (short TTL); login rate limits per IP+account with exponential lockout; session rotation on login (fixation); logout revokes server session; CSRF via SameSite + Origin/Host check + custom header (or token); generic error messages (no account enumeration); invitations use hashed single-use tokens.

## 4. Application hardening

Zod validation on every input; Prisma parameterized queries (raw SQL only in reviewed migrations/RLS helpers); helmet + strict CSP; React escaping, no `dangerouslySetInnerHTML`; rate limiting (Redis); body size limits; CORS allowlist; dependency audit in CI; secrets via env/secret manager, never committed.

## 5. HubSpot-specific

OAuth state: 32-byte random, hashed at rest, 10 min TTL, single use, bound to user+tenant. Redirect URI exact-match. Token encryption at rest (AES-256-GCM, KMS-wrapped keys, key IDs for rotation). Signed-request verification (v3 + timestamp) for webhooks and `hubspot.fetch`. Scope validation after token exchange. See HUBSPOT-INTEGRATION.md.

### HubSpot OAuth (Phase 7, implemented)

- **Tokens at rest:** AES-256-GCM envelope encryption (`TokenCipher`). Each credential gets a random
  data key, wrapped by the master key named in `TOKEN_ENCRYPTION_KEYS` (`id:base64`, newest first).
  The row identity (`cred:<installationId>`, `pending:<id>`) is bound in as AAD, so a ciphertext
  copied onto another tenant's row cannot be opened. Rotation: add a new key first; tokens are
  re-sealed under it the next time they are used.
- **Tokens never leave the server:** not in API responses, logs (pino redaction covers `*.code`,
  `*.client_secret`, `*.access_token`, `*.refresh_token`, `*.claim`), audit metadata or the browser.
- **State and login CSRF:** state is random, hashed at rest, single use, 10 min TTL and bound to the
  user who started it. The callback also needs that same signed-in session, so an attacker cannot
  trick a victim into connecting the attacker's HubSpot account. Admin role is re-checked at callback.
- **One portal, one company:** a DB unique constraint plus an explicit check; a second company
  gets `portal_in_use`. The `installation_by_portal` RLS policy lets the app look up an ACTIVE
  installation only by an explicitly named portal (`withPortal`); credentials stay tenant-only.
- **Marketplace-initiated installs:** the callback only redirects to `returnUrl` when it is https and
  on hubspot.com (checked before the code is spent). Tokens are parked in `PendingInstallation`
  (24 h, one per portal) and attached only by a signed-in admin presenting a single-use claim token,
  delivered in a URL fragment so it never reaches servers or logs.
- **Refresh:** row-locked (`FOR UPDATE`), so concurrent workers refresh once. `invalid_grant` marks the
  installation REVOKED and deletes the credentials.

### HubSpot sync (Phase 8, implemented)

- **The portal never comes from a job.** A queue message carries only `{tenantId, jobId}`. The worker
  loads the job under that company's RLS (a mismatched pair finds nothing), then takes the HubSpot
  account and tokens from that company's own installation. Tested with two companies, identical lead
  emails, shuffled concurrent processing, and a deliberately mismatched payload.
- **Minimal payload:** no lead data or tokens in Redis; the lead is read from Postgres when the job runs.
- **Nothing destructive:** blank fields are never sent; Hey! Agent never deletes or merges HubSpot
  contacts; `notes` are not syncable. Overwrite-policy defaults protect data typed in HubSpot.
- **Rate limit:** 100 requests / 10 s per portal across all workers (Redis), under HubSpot's 110.
  Waiting does not consume retry attempts.
- **Stored errors** are truncated to 300 characters and scrubbed of bearer/token patterns; the HTTP
  status and HubSpot's correlation ID are kept for support.
- **Recovery sweep** uses one `SECURITY DEFINER` function that returns IDs only (see DATABASE.md).

### HubSpot UI extensions (Phase 9, implemented)

- **Authentication is the signature, not a session.** `/hubspot/extension/*` accepts only requests signed by HubSpot
  with our client secret (v3, 5 minute window, constant-time compare, raw body). Cookies are ignored; the routes sit
  outside the CSRF guard because nothing there trusts a cookie. Unsigned, wrongly signed, stale and tampered requests
  (portal, object ID or body changed after signing) are rejected and logged without secrets.
- **Portal comes only from the verified URL**, then resolves to one company through the `installation_by_portal`
  policy; all reads are tenant-scoped. Tested with two companies that share the same HubSpot contact ID.
- **Data minimisation:** the card shows data already synced into HubSpot plus visit outcomes and agent names. Visit
  notes, emails and phone numbers of leads are not returned.
- **Claim links** are issued only on a signed POST and travel in the URL fragment (see HUBSPOT-INTEGRATION.md for the
  residual risk).
- The signed URL is rebuilt from `PUBLIC_API_URL`, so a forged `Host` header cannot influence verification.

### Reports and webhooks (Phase 10, implemented)

- **Reports are scoped in the query, not the page:** admins get company-wide figures, agents only rows built from their own
  leads/visits (deleted leads never count); the sync report is admin-only. All queries run under tenant RLS.
- **CSV:** exports are audited; cells that start with `= + - @` (or tab/CR) are prefixed with `'` so spreadsheets do not run
  them as formulas; downloads are `no-store`. Agents can export only what they can see.
- **Webhook endpoint:** outside cookies and CSRF, authenticated only by HubSpot's signature over the raw body (v3 with a
  5 minute window; legacy v1 accepted if no v3 header, safe because handlers are idempotent). The URL used for verification
  is built from `PUBLIC_API_URL`, never the Host header. Bad signatures are rejected before parsing the events, logged without
  payload.
- **Minimal retention:** only ID fields of an event are queued; HubSpot property values in the payload are discarded on arrival.
- **Portal -> company** by the verified payload's portal ID through `withPortal`; an event can never touch another company.
  Tested with colliding contact IDs across two companies.
- **Daily connection check** uses a `SECURITY DEFINER` function that returns tenant IDs only (see DATABASE.md); it never reads
  tokens or leads across tenants.

### Hardening (Phase 11, implemented)

- **Headers:** the API sends `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; base-uri 'none'`,
  HSTS (2 years), `no-referrer`, `nosniff`, CORP `same-site`, and `Cache-Control: no-store` on every response. The web
  container (nginx) sends its own strict CSP (self only, no framing), `nosniff`, referrer and permissions policies.
- **No CORS at all.** The browser app is same-origin (nginx forwards `/api`; Vite proxies in development), so no
  cross-origin header is ever returned.
- **Rate limits:** per-IP limit on the whole cookie API (`API_RATE_LIMIT_PER_MINUTE`, default 600) on top of the stricter auth
  limiter; a separate, higher limit for signed HubSpot routes (`HUBSPOT_RATE_LIMIT_PER_MINUTE`, default 3000). `/healthz` and
  `/readyz` are not throttled. Limits are per process and in memory: with several API instances the effective limit is
  per instance (acceptable at this scale; move to the Redis store before scaling out widely).
- **Production guard rails** (`parseEnv`): refuses to start with http URLs, `TRUST_PROXY=0`, the console email provider,
  or HubSpot configured without `TOKEN_ENCRYPTION_KEYS`/secret.
- **Request IDs and access log:** each request gets (or keeps a well-formed caller) `x-request-id`; one access-log line per
  request with method, path (no query string), status and duration.
- **Containers** run as the non-root `node` / `nginx-unprivileged` users; images contain no `.env`.
- **Supply chain:** `pnpm audit --prod` (clean at Phase 11), run in CI on every push. Dependency updates are manual.
- **Pen-test checklist:** see PENTEST-CHECKLIST.md; automated items run in `security.int.test.ts`.

Known gaps (honest list): no WAF; rate limits are per instance, not shared; no automated image CVE scan in CI yet;
KMS is not used (master key lives in the platform secret store, see DEPLOYMENT.md); no external penetration test has been done.

## 6. Logging & audit

pino structured logs with redaction (tokens, passwords, secrets, authorization, emails/phones masked where feasible); request IDs; Sentry with PII scrubbing. AuditLog for auth events, role changes, installation changes, exports, deletions.

## 7. Privacy, retention, deletion (design)

Data minimization (no unnecessary personal fields). Per-tenant deletion: disconnect HubSpot (uninstall endpoint), purge job deletes tenant data in dependency order, then credentials; backups age out within a documented window. Contact-level deletion honoring HubSpot privacy-deletion events (`contact.privacyDeletion` is an available subscription — **[VERIFY]** semantics). SyncLog/AuditLog retention defaults: 90 days / 1 year (to be confirmed with counsel). Privacy policy and DPA drafts in Phase 12, legal review required.

## 8. Backup & recovery

Managed Postgres PITR, daily snapshots, quarterly restore drill; RPO ≤ 5 min, RTO ≤ 4 h targets (aspirational until tested).

## Invitations (Phase 4)

- Tokens are 256-bit random values; only `sha256(token)` is stored. Single use (claimed with an
  atomic conditional update, so two simultaneous accepts cannot both win). 7-day expiry.
- The invitee has no tenant context, so the lookup uses RLS policies `invitation_by_token` and
  `tenant_by_invitation_token`: exactly one invitation (and its tenant's name/status) is readable
  when `app.invitation_token_hash` is set for the transaction. No SECURITY DEFINER function, so it
  does not depend on which role owns the tables. Writes still happen inside `withTenant`.
- Unknown, used, expired and revoked tokens produce the identical 400 response.
- An invitation is bound to one email. A signed-in user with another address cannot claim it.
  Existing accounts cannot be taken over through the public accept route (409): they must sign in.
- Accepting by token proves control of the invited mailbox, so the new account is marked verified.
- Safeguards: cannot deactivate yourself or the last active admin; cannot change your own role;
  deactivation blocks access at once (every tenant request re-checks membership status).
- Audit events: `invitation.created|revoked|accepted`, `member.updated|activated|deactivated`.
- Login `?next=` accepts only same-site relative paths (open-redirect guard).

## Territories (Phase 5)

- Every query runs in `withTenant` (RLS) and also filters by `tenantId`. Assigning a member from
  another company is rejected by the service (404) and, as a second layer, by the composite foreign
  keys on `agent_territories`.
- Field agents are narrowed in the service layer to assigned territories (the RBAC map alone only
  says they may read). An unassigned territory returns 404, not 403, so its existence is not revealed.
  Agents never receive colleagues' names or emails.
- Deleting is refused while active leads reference the territory (no orphaned references).
- Audit events: `territory.created|updated|deleted|agent_assigned|agent_unassigned` (repeat
  assignments are not re-audited).

## Leads and visits (Phase 6)

- All access is inside `withTenant` (RLS) with explicit `tenantId` filters. Field-agent narrowing
  (`assignedMemberId = me`) is applied in one function (`leadScope`) reused by leads, visits and
  follow-ups, so no endpoint can forget it. Inaccessible leads and visits are 404, not 403.
- Cross-company references are rejected: territory and assignee are looked up inside the tenant
  (400), backed by the database same-tenant trigger and composite foreign keys.
- Duplicate warnings reveal as little as possible to agents (see API.md). Admins see full details.
- Search is parameterised by Prisma (`contains`, case-insensitive); tests cover wildcard and SQL-looking input.
- Reassigning, assigning and deleting leads are admin-only (`leads:assign`, `leads:delete`).
- Visits record the acting member server-side; clients cannot set the author. Future-dated visits
  are rejected.
- Audit events: `lead.created` (with `forcedDuplicate`), `lead.updated`, `lead.assigned`,
  `lead.deleted`, `visit.created`, `visit.updated`.

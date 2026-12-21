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

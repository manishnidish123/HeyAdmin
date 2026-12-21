# Hey! Agent — API (Phase 0 draft)

Base: `/api/v1`. JSON. Session cookie auth; mutating requests need CSRF header. Tenant-scoped routes: `/api/v1/t/:tenantId/...` (tenantId validated against membership). Errors: `{ error: { code, message, details? } }`. Lists: `?page&pageSize&q&sort`. Roles: PA = platform admin, CA = company admin, FA = field agent.

## Auth & onboarding (public unless noted)

| Method    | Path                                         | Notes                                            |
| --------- | -------------------------------------------- | ------------------------------------------------ |
| POST      | /auth/register                               | Creates tenant + admin; sends verification email |
| POST      | /auth/verify-email                           | token                                            |
| POST      | /auth/login · /auth/logout                   | rate-limited                                     |
| POST      | /auth/forgot-password · /auth/reset-password |                                                  |
| POST      | /auth/accept-invitation                      | token + password                                 |
| GET       | /me                                          | user, memberships                                |
| POST      | /me/active-tenant                            | switch tenant (membership checked)               |
| GET/PATCH | /t/:tid/onboarding                           | CA — checklist state                             |

## Tenant (CA)

GET/PATCH `/t/:tid/company` · GET/PATCH `/t/:tid/settings` (duplicate-detection config)

## Agents

GET `/t/:tid/agents` (CA) · POST `/t/:tid/agents/invite` (CA) · GET/PATCH `/t/:tid/agents/:id` (CA; FA self read) · POST `/agents/:id/activate|deactivate` (CA) · GET `/agents/:id/leads|visits|performance` (CA; FA own) · POST/DELETE `/agents/:id/territories/:territoryId` (CA)

## Territories

GET (CA all; FA assigned) · POST · GET/PATCH/DELETE `/t/:tid/territories/:id` (CA; delete guarded) · GET `/territories/:id/customers`

## Leads / customers

GET `/t/:tid/leads?agentId&territoryId&status&q` (FA scoped) · POST (duplicate check; 409 with candidates unless `?force`) · GET/PATCH `/leads/:id` · POST `/leads/:id/assign` (CA) · GET `/leads/:id/activity` · POST `/leads/:id/notes`

## Visits

POST `/t/:tid/leads/:id/visits` · GET `/leads/:id/visits` · PATCH `/visits/:id` · GET `/t/:tid/follow-ups?mine=true`

## Dashboard & reports (CA all; FA own)

GET `/t/:tid/dashboard`

### Reports (Phase 10)

`GET /t/:tid/reports/:name[?from=YYYY-MM-DD][&to=YYYY-MM-DD][&format=csv]`, permission `reports:view`
(both roles). Names: `agent-leads`, `territory-leads`, `lead-status`, `visits`, `follow-ups`, `sync`.

- Company admins see the whole company; field agents see only their own assigned leads and their own visits.
  `sync` (HubSpot sync problems) is admin-only (403 for agents).
- `from`/`to` are inclusive UTC dates; lead reports filter on creation date, `visits` on visit date;
  `follow-ups` and `sync` are live snapshots and ignore them. `from` after `to` is 400.
- JSON: `{name, title, columns[{key,label}], rows[], truncated, range}` (at most 5000 rows).
- `format=csv`: UTF-8 CSV attachment (`heyagent-<name>-<date>.csv`, BOM, CRLF), spreadsheet formulas neutralised
  (cells starting `= + - @` get a leading `'`), `Cache-Control: no-store`. Every export is audited
  (`report.exported` with report name and row count); plain views are not.

## HubSpot (CA)

| Method  | Path                                | Notes                                                      |
| ------- | ----------------------------------- | ---------------------------------------------------------- |
| POST    | /t/:tid/hubspot/connect             | returns authorize URL (state issued)                       |
| GET     | /hubspot/oauth/callback             | public; handles state flow and marketplace "finalize" flow |
| GET     | /t/:tid/hubspot                     | configured/connected, portal, scopes — never tokens        |
| POST    | /t/:tid/hubspot/claim               | body `{token}`; claim pending marketplace install          |
| POST    | /t/:tid/hubspot/disconnect          | calls HubSpot uninstall endpoint, wipes credentials        |
| GET/PUT | /t/:tid/hubspot/mappings            | field mapping (defaults overlaid by saved rows)            |
| GET     | /t/:tid/hubspot/sync                | counts by lead sync status + last 25 jobs (redacted error) |
| POST    | /t/:tid/hubspot/sync/all            | 202 `{queued}`; queue every lead (409 if not connected)    |
| POST    | /t/:tid/hubspot/sync/jobs/:id/retry | 202; only FAILED jobs, else 404                            |
| POST    | /t/:tid/hubspot/sync/leads/:id      | 202; queue one lead                                        |

Phase 8: the sync endpoints are admin-only (`hubspot:manage`). `PUT /mappings` takes
`{mappings:[{localField, hubspotProperty, overwritePolicy: NEVER|IF_EMPTY|ALWAYS, enabled}]}`; it
rejects unknown fields (`notes` is not mappable), property names not matching `^[a-z][a-z0-9_]*$`,
the reserved `hey_agent_lead_id` (400 `RESERVED_PROPERTY`) and two fields writing one property
(400 `DUPLICATE_PROPERTY`). Creating, editing or reassigning a lead queues a sync automatically
when HubSpot is connected; no extra call is needed.

Implemented in Phase 7: `connect`, `callback`, status (`GET /t/:tid/hubspot`), `claim`, `disconnect`.
All tenant routes need `hubspot:manage` (Company Admin); other roles get 403 and other companies 404.
`connect` returns 409 `ALREADY_CONNECTED`, or 503 `HUBSPOT_NOT_CONFIGURED`. `claim` returns 400
`INVALID_CLAIM`, 409 `PORTAL_IN_USE` or 409 `ALREADY_CONNECTED`. `disconnect` returns 204 (409
`NOT_CONNECTED` if nothing is connected). The callback never returns JSON on the happy path: it
302-redirects to `WEB_URL/app/hubspot?status=...|error=<reason>` (or to HubSpot's `returnUrl`),
and answers 400 `INVALID_RETURN_URL` for a `returnUrl` that is not an https hubspot.com address.

## HubSpot-facing (signature-verified, no cookie)

Phase 9, under `/api/v1/hubspot/extension` (every call must carry a valid v3 signature; otherwise 401
`INVALID_SIGNATURE`; `portalId` must be numeric, otherwise 400):

| Method | Path              | Response                                                                                                                     |
| ------ | ----------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| GET    | /card?objectId=ID | `{linked:false}` or `{linked:true, lead, nextFollowUp, visits[]}`; 404 `NOT_CONNECTED` if the account is not connected       |
| GET    | /home             | `{state:'connected', companyName, counts, manageUrl, leadsUrl}`, `{state:'pending', expiresAt}` or `{state:'not_connected'}` |
| POST   | /home/claim-link  | `{url}` with a one-time token in the fragment; 404 `NOTHING_PENDING`, 409 `ALREADY_CONNECTED`                                |

All responses are `Cache-Control: no-store`. The card never returns visit notes.

### Webhooks (Phase 10)

`POST /api/v1/hubspot/webhooks`: HubSpot delivery, a JSON array of events (at most 500). Authenticated by
`X-HubSpot-Signature-v3` + `X-HubSpot-Request-Timestamp` (5 minute window) over the raw body, or, if no v3 header is
sent, the legacy `X-HubSpot-Signature` (SHA-256 of client secret + body). Responses: `200 {accepted}` once queued;
401 bad signature; 400 body is not an array; 503 `QUEUE_UNAVAILABLE` (HubSpot retries). Events without a `portalId`
or event type are skipped rather than failing the batch.

POST `/hubspot/webhooks` (v3 signature) · GET/POST `/hubspot/extension/*` for App Home & contact card (v3 signature; tenant resolved from verified portalId).

## Platform admin (PA)

GET `/admin/tenants` · PATCH `/admin/tenants/:id/status` · GET `/admin/health` · GET `/admin/queues` (Bull Board) · GET/PUT `/admin/settings` · GET `/admin/subscriptions` (future)

## Ops

GET `/healthz`, `/readyz`.

### Dashboard (Phase 3)

`GET /api/v1/t/:tenantId/dashboard` (permission `dashboard:read`; both roles). Returns counts, leads by status, five recent leads and HubSpot connection state, scoped by role (field agents see only their own leads/visits; staffing figures are `null`). See `docs/UX-ACCESSIBILITY.md`.

### Agents & invitations (Phase 4)

All under `/t/:tid/agents`, admin only (`agents:read` / `agents:write`); field agents get 403, non-members 404.

| Method | Path                                        | Notes                                                                                          |
| ------ | ------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| GET    | `/agents`                                   | `{ members[], invitations[] }` (pending invitations include `expired`)                         |
| POST   | `/agents/invite`                            | `{ email, role? }` -> 201. Replaces any pending invite for that email. 409 if already a member |
| POST   | `/agents/invitations/:id/resend`            | New token and expiry, new email                                                                |
| DELETE | `/agents/invitations/:id`                   | Revoke (204)                                                                                   |
| PATCH  | `/agents/:memberId`                         | `{ phone?, role? }`. Cannot change own role; cannot demote the last active admin               |
| POST   | `/agents/:memberId/deactivate` / `activate` | 204. Cannot deactivate yourself or the last active admin. Takes effect immediately             |

Public / session routes for the invitee:

| Method | Path                      | Notes                                                                                                                       |
| ------ | ------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/auth/invitation?token=` | Preview `{ email, companyName, role, hasAccount }`. Same 400 for unknown, used, expired, revoked                            |
| POST   | `/auth/accept-invitation` | `{ token, name, password }` creates a verified account and joins. 409 if the email already has an account                   |
| POST   | `/me/accept-invitation`   | `{ token }`; signed in as the invited email only (403 `INVITATION_EMAIL_MISMATCH` otherwise); switches the active workspace |

Invitation links: `${WEB_URL}/accept-invitation?token=...`, valid 7 days, single use. Max 50 pending per company.

### Territories (Phase 5)

Under `/t/:tid/territories`. Reads need `territories:read`, writes `territories:write` (admin only).

| Method | Path                    | Notes                                                                                                          |
| ------ | ----------------------- | -------------------------------------------------------------------------------------------------------------- |
| GET    | `/`                     | Admin: all. Field agent: only assigned. `{ territories[] }` with `agentCount`                                  |
| GET    | `/:id`                  | Includes `agents[]` for admins (empty for agents). Unassigned territory: 404 for a field agent                 |
| POST   | `/`                     | `{ name, description?, centerLat?, centerLng?, radiusM? }`. Area is all-or-nothing. 409 `TERRITORY_NAME_TAKEN` |
| PATCH  | `/:id`                  | Partial. Touching any area field requires all three (null clears the area)                                     |
| DELETE | `/:id`                  | Soft delete + unassign. 409 `TERRITORY_HAS_LEADS` (with `details.leads`) while active leads remain             |
| POST   | `/:id/agents`           | `{ memberId }`, idempotent, 204. Member must be ACTIVE (409 `MEMBER_NOT_ACTIVE`)                               |
| DELETE | `/:id/agents/:memberId` | 204, or 404 if not assigned                                                                                    |

Validation: name 2-80 chars, unique per company case-insensitively among non-deleted territories;
latitude -90..90, longitude -180..180, radius 1..1,000,000 m. Assignment is managed from the
territory side only (the earlier draft's `/agents/:id/territories/:territoryId` was dropped as redundant).

### Leads, visits and follow-ups (Phase 6)

Under `/t/:tid`. Admins see every active lead; **field agents only leads assigned to them** (anything else is 404).

| Method | Path                | Notes                                                                                                                           |
| ------ | ------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/leads`            | `?q&status&territoryId&agentId&page&pageSize(<=100)&sort=newest\|oldest\|name`. `agentId` is ignored for agents                 |
| POST   | `/leads`            | Duplicate check; 409 `DUPLICATE_LEAD` with `details.candidates[]` unless `?force=true`. Agents' leads are auto-assigned to them |
| GET    | `/leads/:id`        | 404 if not accessible                                                                                                           |
| PATCH  | `/leads/:id`        | Partial. Email/phone changes re-run the duplicate check (`?force=true` to override). Agents cannot set `assignedMemberId` (403) |
| POST   | `/leads/:id/assign` | Admin. `{ memberId: uuid \| null }`; member must be ACTIVE in the company                                                       |
| DELETE | `/leads/:id`        | Admin. Soft delete                                                                                                              |
| GET    | `/leads/:id/visits` | Newest first                                                                                                                    |
| POST   | `/leads/:id/visits` | `{ visitedAt?, outcome?, notes?, nextFollowUpAt? }`. Not in the future (5 min skew); follow-up must be after the visit          |
| PATCH  | `/visits/:id`       | Admin: any visit. Agent: own visits on leads still assigned to them                                                             |
| GET    | `/follow-ups`       | `?mine=true` limits an admin to their own leads. Sorted soonest first, `overdue` flag                                           |

Rules:

- **Normalisation:** email lowercased; phone reduced to digits (7-15). Duplicates match on either, among non-deleted leads of the same company.
- **Duplicate privacy:** a field agent warned about a colleague's lead gets a masked candidate (`id: null`, name as "Sam S.", no contact details, no assignee).
- **Territory:** agents may only use territories they are assigned to; admins any active territory. Deleted or foreign territories are 400 `INVALID_TERRITORY`.
- **Follow-up definition:** a follow-up is pending while it is on the lead's _latest_ visit; a newer visit supersedes it. The dashboard's "Follow-ups due" uses the same rule.
- Not implemented from the original draft: `/leads/:id/activity` and `/leads/:id/notes` (notes live on the lead and on visits).

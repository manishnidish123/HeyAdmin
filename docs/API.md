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

GET `/t/:tid/dashboard` · GET `/t/:tid/reports/{agent-leads|territory-leads|lead-status|visits|follow-ups|sync}` (+ CSV export, audited)

## HubSpot (CA)

| Method  | Path                                          | Notes                                                      |
| ------- | --------------------------------------------- | ---------------------------------------------------------- |
| POST    | /t/:tid/hubspot/connect                       | returns authorize URL (state issued)                       |
| GET     | /hubspot/oauth/callback                       | public; handles state flow and marketplace "finalize" flow |
| GET     | /t/:tid/hubspot/status                        | portal, scopes, health — never tokens                      |
| POST    | /t/:tid/hubspot/claim                         | claim pending marketplace install                          |
| POST    | /t/:tid/hubspot/disconnect                    | calls HubSpot uninstall endpoint, wipes credentials        |
| GET/PUT | /t/:tid/hubspot/mappings                      | property mapping                                           |
| POST    | /t/:tid/hubspot/properties/discover           | check/create custom properties                             |
| GET     | /t/:tid/sync/jobs · /sync/jobs/:id/logs       | history                                                    |
| POST    | /t/:tid/sync/jobs/:id/retry · /leads/:id/sync | manual retry                                               |

## HubSpot-facing (signature-verified, no cookie)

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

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

# Hey! Agent — Architecture (Phase 0)

Status: **Proposed — awaiting review.** No application code exists yet.

## 1. Product architecture

One central multi-tenant SaaS. Every company is a **tenant** inside the same deployment. HubSpot is an integration target, not the system of record.

```
 Browser (React SPA)           HubSpot (customer portals)
        |                        |  App card / App Home  (hubspot.fetch, signed)
        | HTTPS, cookie session  |  Webhooks (signed v3)   OAuth redirect
        v                        v
   +---------------------------------------+
   |  apps/api  (Express, Zod, Prisma)     |---> PostgreSQL (RLS)
   |  auth, RBAC, tenant context, REST     |---> Redis (BullMQ, rate limits)
   +------------------+--------------------+
                      | enqueue
                      v
   +---------------------------------------+
   |  apps/worker (BullMQ)                 |---> HubSpot APIs (per-tenant token)
   |  sync, webhooks, reconcile, email     |
   +---------------------------------------+
```

- **apps/web** — React + Vite + Tailwind + shadcn/ui. Landing page, auth, onboarding, dashboard, modules. Never talks to HubSpot directly and never sees tokens.
- **apps/api** — all business logic, authz, tenant enforcement, OAuth endpoints, webhook receiver, HubSpot-extension endpoints.
- **apps/worker** — BullMQ consumers. Shares `packages/*` with the API; no HTTP surface except a health port.
- **hubspot/project** — HubSpot developer project (app config, app card, App Home, webhooks config). Independent of `apps/web`.

## 2. Monorepo structure

```
hey-agent/
  apps/{web,api,worker}/
  packages/
    database/        Prisma schema, migrations, RLS SQL, tenant-scoped client
    shared/          Zod schemas, enums, DTO types shared by web+api+worker
    hubspot-client/  Typed HubSpot REST wrapper (oauth, contacts, properties), rate-limit aware
    auth/            Password hashing, sessions, CSRF, RBAC policy
    config/          Env validation (Zod), shared tsconfig/eslint
  hubspot/project/   hsproject.json + src/app/** (created via `hs project create`, never hand-invented)
  infrastructure/{docker,deployment}/
  docs/
```

Dependency rule: `apps/*` → `packages/*`; packages never import apps; `hubspot/project` imports nothing from the monorepo (it calls our API over HTTPS).

## 3. Key decisions (and deviations from the brief)

| #   | Decision                                                                                                                                                                                                            | Reason                                                                                                                                                                                                                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | OAuth uses HubSpot's **date-versioned** token endpoint (`POST https://api.hubspot.com/oauth/2026-09/token`, form-encoded body) rather than literal "v3".                                                            | Docs: v1 is legacy; 2026-09 puts secrets in the body. `/oauth/v3/token` still appears in the quickstart; kept as a fallback behind a config flag.                                                                                                          |
| D2  | HubSpot project `platformVersion` is taken from the CLI, not chosen by hand. **Resolved in Phase 1:** `hs project create` (CLI 8.19) defaults to and we use **2026.09** (choices also include 2025.2, 2026.03).     | Docs mention several versions in different places.                                                                                                                                                                                                         |
| D3  | Marketplace installs may begin **inside HubSpot with no `state`** (`code`, `returnUrl`, `step=finalize`). Callback must support a "pending installation → claim by tenant admin" flow.                              | See HUBSPOT-INTEGRATION.md §3.                                                                                                                                                                                                                             |
| D4  | Contacts are upserted by a custom **unique** property (`hey_agent_lead_id`), not by email.                                                                                                                          | Leads may lack email; HubSpot upsert-by-email fails on missing email and hurts the 95% success-rate requirement.                                                                                                                                           |
| D5  | App card / App Home use `hubspot.fetch()` to **our own backend**, not HubSpot serverless functions. Backend is local + ngrok during development, DigitalOcean in production.                                        | Serverless functions need an Enterprise subscription to install; our backend already holds tenant data and credentials.                                                                                                                                    |
| D6  | Server-side sessions (opaque ID in HttpOnly cookie), stored in Postgres.                                                                                                                                            | Instant revocation, no JWT-in-browser.                                                                                                                                                                                                                     |
| D7  | Shared database, shared schema, `tenant_id` + Postgres RLS.                                                                                                                                                         | Scales to thousands of tenants; DB-level backstop to app-level checks.                                                                                                                                                                                     |
| D8  | Email: **Gmail API via Google Cloud Console** (decided). Sending sits behind an `EmailProvider` interface (`packages/shared`) so it can be swapped (SES/Postmark) without touching business code. Dev uses Mailpit. | Verification, reset and invites need transactional email. Caveat: Gmail API has daily sending caps (roughly 500/day for free Gmail, 2,000/day for Workspace) and needs a Workspace account with a dedicated sender; fine for launch, revisit before scale. |
| D9  | Marketplace install: **HubSpot OAuth only** with the pending-installation claim step (decided). No partner sign-in.                                                                                                 | Simpler; claim happens inside App Home.                                                                                                                                                                                                                    |
| D10 | Distribution: start with `private` (allowlisted) distribution; switch to `marketplace` and list later (decided).                                                                                                    | Install-count thresholds for listing/certification. Note OAuth code is identical for both.                                                                                                                                                                 |

## 4. Technology notes

- Node 22 LTS, pnpm workspaces, TypeScript strict, ESM.
- Prisma + PostgreSQL 16; Redis 7; BullMQ; Zod; Vitest; Playwright; pino logging; Sentry.
- Argon2id for passwords.
- Queue dashboard: Bull Board, mounted on a platform-admin-only route.
- Exact dependency versions are verified at install time in Phase 1 (not pinned here from memory).

## 5. Request lifecycle (tenant safety)

1. Session cookie → `userId`.
2. Client sends active tenant via `X-Tenant-Id` (or path). **Untrusted.**
3. Middleware loads `TenantMember(userId, tenantId)`; 403 if absent or inactive; attaches `{tenantId, role}`.
4. Handler runs inside a DB transaction that executes `SET LOCAL app.tenant_id = …` so RLS applies.
5. Service layer checks role permissions via one central policy map.

Worker jobs carry `tenantId` in the payload and open the same tenant-scoped transaction; the HubSpot token is resolved from the tenant's installation only.

## 6. Local development requirements

Detected on this machine: Node v22.23.2. **Missing:** pnpm, Docker, psql, HubSpot CLI.

Phase 1 prerequisites: pnpm (via corepack), Docker Desktop, HubSpot CLI (docs require ≥ 7.6.0), Git (workspace is not yet a repo), a HubSpot developer account plus two developer test accounts, **ngrok** (account + reserved static domain recommended) for OAuth/webhook/`hubspot.fetch` testing (HubSpot allows `http://localhost` only for redirect testing; webhooks and `hubspot.fetch` need public HTTPS, and `hubspot.fetch` rejects `localhost`).

`docker-compose.yml` provides Postgres 16, Redis 7, Mailpit (dev SMTP).

## 7. Production: DigitalOcean (later); local + ngrok for now → see DEPLOYMENT.md

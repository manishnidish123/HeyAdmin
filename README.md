# Hey! Agent

Multi-tenant field agent, territory and lead management SaaS with HubSpot Marketplace integration.

**Status: Phase 1 (monorepo and dev environment) — awaiting review.** Start with [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Other docs: DATABASE, API, HUBSPOT-INTEGRATION, SECURITY, DEVELOPMENT-ROADMAP, DEPLOYMENT, MARKETPLACE-CHECKLIST.

## Prerequisites

Node 22, pnpm 12, Docker Desktop, HubSpot CLI (`@hubspot/cli`), ngrok (reserved domain).

## Local setup

```bash
pnpm install
cp .env.example .env        # then adjust values
pnpm infra:up               # Postgres 16, Redis 7, Mailpit (http://localhost:8025)
pnpm dev:api                # http://localhost:3003/healthz
pnpm dev:worker             # connects to Redis
pnpm dev:web                # http://localhost:5173
ngrok http 3003 --url https://<your-reserved-domain>   # public URL for HubSpot
```

## Quality checks

`pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm test` (or `pnpm check` for lint + typecheck + test). CI runs all of them.

## Manual test steps (Phase 1)

1. `pnpm infra:up`, then `docker compose ps`: postgres, redis and mailpit show `healthy`.
2. `pnpm dev:api`, then `curl http://localhost:3003/healthz` returns `{"status":"ok"}`.
3. Start ngrok, then `curl https://<your-reserved-domain>/healthz` returns the same.
4. `pnpm dev:worker` logs "worker connected to redis".
5. `cd hubspot/project && hs project validate` reports `valid: true`.

## HubSpot project

`hubspot/project` was generated with `hs project create` (platform version 2026.09, private distribution, OAuth). Redirect and fetch URLs point at the ngrok dev domain and must change when moving to DigitalOcean. Nothing has been uploaded to any HubSpot account yet.

## Phase 2: database, auth, tenancy

Setup (after `pnpm infra:up`): `pnpm db:setup` applies migrations as the owner role and sets the
`heyagent_app` password from `APP_DATABASE_URL`. The API connects only as `heyagent_app`
(NOSUPERUSER, NOBYPASSRLS), so Postgres RLS applies to every query.

Automated checks: `pnpm test` runs unit tests and ~45 integration tests against a throwaway
`heyagent_test` database (registration, login, lockout, reset, CSRF, cross-tenant 404s, RLS,
pooled-connection leak, composite FKs, one-portal-one-tenant, append-only audit log).

Manual test (API on port 3003, Mailpit at http://localhost:8025):

```bash
H='-H content-type:application/json -H x-heyagent-csrf:1 -H Origin:http://localhost:5173'
curl -i -c jar $H -d '{"email":"a@example.com","password":"correct horse battery","companyName":"Acme","name":"Ann"}' localhost:3003/api/v1/auth/register
# open Mailpit, copy the verification token, then:
curl -i $H -d '{"token":"<token>"}' localhost:3003/api/v1/auth/verify-email
curl -i -c jar $H -d '{"email":"a@example.com","password":"correct horse battery"}' localhost:3003/api/v1/auth/login
curl -b jar localhost:3003/api/v1/me
```

Check the field names against `packages/shared/src/auth-schemas.ts`. A tenant ID you are not a
member of returns 404 on `/api/v1/t/:tenantId/*`.

Known deferrals: email sending is fire-and-forget; invitation lookup arrives in Phase 4;
platform-admin RLS bypass later; auth rate limiting uses a memory store (Redis store later).

## Phase 3: web app (landing, auth screens, app shell, dashboard)

Run: `pnpm infra:up && pnpm db:setup`, then in two terminals `pnpm dev:api` and `pnpm dev:web`
and open http://localhost:5173.

Manual test:

1. `/` shows the landing page; "Get started" goes to `/register`.
2. Register a company. You always see "Check your email". Open Mailpit (http://localhost:8025) and
   click the verification link; the page says the email is verified.
3. Sign in at `/login`. You land on `/app` with the company overview (all zeros on a new account)
   and a "Getting started" checklist.
4. Wrong password shows an error; submitting empty fields shows inline errors and sends no request.
5. Narrow the window below 1024 px: the sidebar becomes a menu button that opens a navigation drawer.
6. Tab through any page: a "Skip to main content" link appears first, focus rings are visible.
7. Account menu > Sign out returns to `/login`; visiting `/app` signed out redirects to `/login`.
8. Forgot password: request a link, open it from Mailpit, set a new password, sign in.

Tests: `pnpm test` now also runs the `web` project (jsdom component tests with axe-core a11y checks).
Design system and accessibility notes: `docs/UX-ACCESSIBILITY.md`.

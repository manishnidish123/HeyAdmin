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

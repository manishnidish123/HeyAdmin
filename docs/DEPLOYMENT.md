# Hey! Agent — Deployment recommendation (Phase 0)

## Decision: local + ngrok now, DigitalOcean later

Hey! Agent runs on **our own backend** (never HubSpot serverless functions). HubSpot reaches it over public HTTPS: OAuth redirect, signed webhooks, and `hubspot.fetch()` from the app card / App Home.

### Now (Phases 1–10): local server + ngrok

- API, worker, Postgres, Redis run locally via Docker Compose.
- `ngrok http <api-port>` exposes the API at a public HTTPS URL. That URL goes into: HubSpot `redirectUrls`, webhook `targetUrl`, and `permittedUrls.fetch` in the HubSpot project.
- Dev tunnel (reserved): `ngrok http 3003 --url https://vilma-superfervent-jerri.ngrok-free.dev`. The API listens on **port 3003**; `PUBLIC_API_URL=https://vilma-superfervent-jerri.ngrok-free.dev`. Dev-only value, kept in `.env`/docs, never in code.
- Use a **reserved/static ngrok domain** so the URL doesn't change on every restart. Otherwise each change forces a `hs project upload` plus re-auth of redirect URLs.
- Free ngrok URLs and interstitial pages can break HubSpot's server-to-server calls (`hubspot.fetch`, webhooks). Use a paid plan or reserved domain, and verify early in Phase 1.
- The ngrok host is configured only through env (`PUBLIC_API_URL`) and generated into the HubSpot project config, never hardcoded.
- Dev HubSpot app and test portals only; the production app is a separate HubSpot app with its own client secret.

### Later (Phase 11): DigitalOcean

- **Compute**: Droplets or App Platform running `api` and `worker` containers (separate scaling); `web` as static site/CDN.
- **DB**: DigitalOcean Managed PostgreSQL 16 (standby node, PITR/backups, private VPC networking). Separate roles: migrator, app, platform-admin.
- **Redis**: Managed Valkey/Redis (verify BullMQ compatibility and a `noeviction` policy).
- **Secrets/Keys**: no KMS equivalent comes bundled; options are an external KMS (e.g. AWS KMS or HashiCorp Vault) or an app-level master key from DO App Platform encrypted env vars / Droplet secrets. Decide in Phase 11; the `enc_key_id` envelope design supports either.
- **Edge**: Load balancer or Cloudflare in front, TLS, custom domain (verified domain required for HubSpot certification).
- **Email**: Gmail API (Google Cloud project + OAuth consent/service account), behind the `EmailProvider` interface; mind daily sending limits.
- **Observability**: pino logs to a log service (e.g. Grafana Loki/Better Stack), Sentry, uptime checks, queue-depth alerts.
- **CI/CD**: GitHub Actions → container registry → deploy; migrations as a separate job; staging environment with its own HubSpot app and test portals.
- **IaC**: Terraform (DigitalOcean provider), Phase 11.

Switching from ngrok to DigitalOcean is a config change (new base URL in HubSpot project config + upload), no code change.

## Environments

local + ngrok → staging (DigitalOcean, separate HubSpot app/client secret) → production. Never share OAuth app credentials across environments.

## Operational notes

HubSpot data-hosting regions (US/EU hublets): store `hublet` per installation; confirm EU residency commitments before promising them. Migrations are forward-only, expand/contract. Graceful worker shutdown (SIGTERM drains jobs).

---

# Phase 11 — what exists now

## Images (all verified by building and running them)

`infrastructure/docker/Dockerfile` has four targets built from the repo root:

| Target    | Purpose                                                                  | Runs as |
| --------- | ------------------------------------------------------------------------ | ------- |
| `api`     | Express API (port 3003, `/healthz`, `/readyz`, Docker `HEALTHCHECK`)     | `node`  |
| `worker`  | BullMQ sync + webhook workers, sweeper, reconciler (SIGTERM drains jobs) | `node`  |
| `migrate` | One-shot: `prisma migrate deploy` then sets the app role password        | `node`  |
| `web`     | nginx serving the built SPA; forwards `/api/` to `api:3003`; strict CSP  | `nginx` |

The server packages are TypeScript workspaces executed with `tsx`, so images contain dev dependencies and are larger
than a compiled build (accepted trade-off; revisit if image size or start time matter).

**Rehearsal on one machine** (what we ran for Phase 11): `infrastructure/docker/compose.staging.yml` runs
postgres, redis, `migrate`, `api`, `worker` and `web` from the production images with `NODE_ENV=production`.

```bash
cp infrastructure/docker/staging.env.example infrastructure/docker/staging.env   # fill in (git-ignored)
docker compose -f infrastructure/docker/compose.staging.yml --env-file infrastructure/docker/staging.env up --build
curl -i http://localhost:8080/            # web + CSP headers
curl -i http://localhost:8080/api/v1/me   # 401 JSON from the API through nginx
```

In production mode the API insists on https URLs, so a browser session on `http://localhost:8080` will not work end to end
(the cookie is `Secure`); put TLS in front (load balancer / Cloudflare) for a real staging environment.

## Single-server deployment (live: https://heyadmin.nidish.com)

**Push to `main` and it goes live.** `.github/workflows/deploy.yml` builds the images and pushes them to
`ghcr.io/<owner>/heyagent-{api,worker,migrate,web}:<commit sha>`. The server checks for them every minute
(`auto-deploy.sh`), deploys them, and returns to the previous version if the new one does not start. The workflow turns
green once `/version.txt` on the live site shows the commit.

Everything runs from `/opt/heyagent`: `compose.prod.yml`, `deploy.sh` and `auto-deploy.sh` (copied by hand from
`infrastructure/docker/` when they change) plus two env files described at the top of `compose.prod.yml`. The host Nginx
terminates TLS and proxies to `127.0.0.1:8088`, so `TRUST_PROXY=2`.

- Roll back: `/opt/heyagent/deploy.sh <older commit sha>`. It stays there until the next push. Migrations are not undone.
- Logs: `journalctl -t heyagent-deploy`

## Target topology (DigitalOcean)

```
Cloudflare / DO load balancer (TLS)  ->  web (nginx)  -> /api -> api (2+ instances)
                                                                  worker (1-2 instances)
Managed Postgres 16 (private network, sslmode=require)   Managed Redis/Valkey (noeviction)
```

Order of a release: build + push images (`deploy.yml`) -> run `migrate` as a one-shot job with the **owner**
role -> roll `api`, then `worker`, then `web`. Migrations are expand/contract, so the previous API version keeps working
while migrating. Rollback = redeploy the previous image tag (never roll a migration back; ship a fixing migration).

### Database roles

| Role               | Used by                  | Rights                                                                                 |
| ------------------ | ------------------------ | -------------------------------------------------------------------------------------- |
| `heyagent` (owner) | `migrate` job only       | owns schema; can bypass RLS because it owns the tables. **Never given to api/worker.** |
| `heyagent_app`     | `api`, `worker`          | `NOBYPASSRLS`, no superuser; created by the migration, password set by `migrate`       |
| read-only analyst  | humans (optional, later) | create separately, `NOBYPASSRLS`; there is no platform-admin DB role in use            |

On DigitalOcean Managed Postgres the default `doadmin` user cannot be `SUPERUSER`; create `heyagent` as the owner and verify
the pen-test item 3.6 (`rolsuper`/`rolbypassrls` both false for `heyagent_app`). Connection budget: `DB_POOL_MAX` per process
(default 10) x number of api + worker instances must stay under the server's connection limit.

### Key management decision (`TOKEN_ENCRYPTION_KEYS`)

**Decision for launch:** the master key lives in the platform's secret store (DO App Platform encrypted env var, or a
Droplet secret file readable only by the service user). Rationale: DigitalOcean has no KMS; adding AWS KMS/Vault now adds an
external dependency and a failure mode for a single-region private launch. The envelope design (`enc_key_id` per credential
plus data keys) means moving to a KMS later only changes how the master key is unwrapped, not the stored data.

Rules: one key per environment, never reused; keep a copy in the team password manager, **separate** from database backups
(a backup plus its key is a total compromise; a backup alone is useless).
**Rotation:** prepend a new key (`v2:<base64>,v1:<base64>`), deploy; tokens are re-sealed under `v2` on next use; remove `v1`
once `SELECT count(*)` of credentials still sealed with `v1` is zero (see HUBSPOT-INTEGRATION.md).
**Suspected compromise:** rotate the key, then force-refresh/revoke tokens (installations reconnect), rotate the HubSpot client
secret, and review audit logs. Re-connecting is the safe path because refresh tokens may already be exposed.

## Configuration reference (production)

| Variable                                                     | Notes                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `NODE_ENV=production`                                        | enables `__Host-` Secure cookies and the guard rails below                                                                                                                                                                                                                           |
| `PUBLIC_API_URL`, `WEB_URL`                                  | https only (startup fails otherwise)                                                                                                                                                                                                                                                 |
| `TRUST_PROXY`                                                | number of proxies in front of the API (>= 1; Cloudflare + LB = 2)                                                                                                                                                                                                                    |
| `APP_DATABASE_URL`                                           | `heyagent_app` role, `?sslmode=require`                                                                                                                                                                                                                                              |
| `DATABASE_URL`                                               | owner role, **only** for the `migrate` job                                                                                                                                                                                                                                           |
| `REDIS_URL`                                                  | `rediss://` with password for managed Redis                                                                                                                                                                                                                                          |
| `DB_POOL_MAX`                                                | default 10 per process                                                                                                                                                                                                                                                               |
| `API_RATE_LIMIT_PER_MINUTE`, `HUBSPOT_RATE_LIMIT_PER_MINUTE` | defaults 600 / 3000 per IP per instance                                                                                                                                                                                                                                              |
| `HUBSPOT_CLIENT_ID/SECRET`, `TOKEN_ENCRYPTION_KEYS`          | required together; different values per environment                                                                                                                                                                                                                                  |
| `EMAIL_PROVIDER`, `SMTP_*`, `EMAIL_FROM`                     | `smtp`, `gmail` or `console`. `console` is refused in production. `gmail` sends through the Gmail API over HTTPS (works where outbound SMTP is blocked) and needs `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`; `EMAIL_FROM` must be the authorised Gmail address |

## Observability and alerts to set up

- Ship container stdout (pino JSON) to a log service; search by `requestId`. Access-log line: `msg:"request"`.
- Uptime checks: web `/healthz`, API `/readyz` (database), plus a synthetic login on staging.
- Alerts: 5xx rate, p95 latency, `/readyz` failing, certificate expiry, Postgres CPU/connections, Redis memory (must stay
  below max: `noeviction` means writes fail when full), worker down, sync queue depth/oldest-job age, failed-sync ratio
  (HubSpot requires >= 95% success).
- Sentry: not wired in code yet (needs a DSN and PII scrubbing rules); listed as a Phase 12 task.

## Load test

`pnpm load:test` (`apps/api/scripts/load-test.ts`) seeds one company with 2,000 leads and an admin session directly in the
database, then runs a read-heavy mix (health, `/me`, dashboard, lead pages, search, create lead, report) with N concurrent
workers. Start the target API with `API_RATE_LIMIT_PER_MINUTE=10000000`, otherwise the per-IP limiter answers 429 (the test
fails on 429s unless `--allow-429`). Options: `--url --duration --concurrency --leads --p95-ms --max-error-rate`. It refuses
targets that do not look local/staging, and deletes its data afterwards.

Result recorded at Phase 11 (developer laptop, one API process, Docker Postgres, 20 concurrent clients, 30 s, pool 20):
**~100 req/s, p95 ~300 ms, p99 ~400 ms, 0 server errors** (thresholds: p95 <= 400 ms, <= 1% 5xx). This is a laptop baseline,
not a capacity claim: re-run on staging hardware before launch and record the result here.

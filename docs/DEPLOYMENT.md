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

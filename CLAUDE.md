# CLAUDE.md — Hey! Agent

Multi-tenant SaaS (pnpm monorepo: apps/web, api, worker; packages/*; hubspot/project). Read docs/ before changing architecture.

## Rules

- Work phase by phase (docs/DEVELOPMENT-ROADMAP.md); wait for approval between phases.
- Never trust a client-supplied tenant ID; always go through membership check + tenant-scoped DB context (RLS).
- Never log/return/store-in-browser OAuth tokens. Tokens encrypted at rest.
- HubSpot: verify against official docs (HubSpotDev search-docs/fetch-doc); never invent config filenames or APIs; scaffold with `hs project create/add`; check `get-feature-config-schema` before editing `*-hsmeta.json`. Don't run `hs project dev/watch` from a shell.
- Use raw body for webhook signature verification.
- After each feature: lint, typecheck, tests, update docs, give manual test steps. Never disable tests.
- Zod validation everywhere; controllers/services/repositories separated.

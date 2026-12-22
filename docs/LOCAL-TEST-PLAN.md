# Hey! Agent — local test plan (before Marketplace prep)

Tick boxes as you go. Ngrok domain: `https://vilma-superfervent-jerri.ngrok-free.dev`. HubSpot account: **47342453 only**.

## 0. One-time setup

1. Docker Desktop running, then: `pnpm install`, `pnpm infra:up`, `pnpm db:setup`.
2. In `.env` (you edit it; never paste secrets in chat):
   - `PUBLIC_API_URL=https://vilma-superfervent-jerri.ngrok-free.dev`
   - `WEB_URL=https://vilma-superfervent-jerri.ngrok-free.dev` (open the app through this URL so cookies work on HubSpot's redirect)
   - `TRUST_PROXY=2`
   - `HUBSPOT_CLIENT_ID`, `HUBSPOT_CLIENT_SECRET` (already added)
   - `TOKEN_ENCRYPTION_KEYS=v1:<output of: openssl rand -base64 32>`
3. Four terminals, left running:
   - `pnpm dev:api` (port 3003)
   - `pnpm dev:worker`
   - `pnpm dev:web` (port 5173)
   - `ngrok http 5173 --url https://vilma-superfervent-jerri.ngrok-free.dev`
4. Open `https://vilma-superfervent-jerri.ngrok-free.dev` (click through the ngrok notice once). Mail arrives in Mailpit: http://localhost:8025.

## A. Automated (no HubSpot)

- [ ] `pnpm check` (lint, typecheck, 369 tests)
- [ ] `E2E_CHANNEL=chrome pnpm e2e`
- [ ] `pnpm load:test --duration 30` (API started with `API_RATE_LIMIT_PER_MINUTE=10000000`)

## B. Core product (browser)

1. Account
   - [ ] Register company "Test Co A" -> verification email in Mailpit -> open link -> sign in.
   - [ ] Wrong password 5+ times locks the account; forgot-password email works and the link works once only.
2. Agents
   - [ ] Agents page -> invite a field agent -> email in Mailpit.
   - [ ] Accept in a **second browser profile** (or private window); agent lands in the app.
   - [ ] Admin deactivates the agent -> agent's next click is refused.
3. Territories / leads
   - [ ] Create 2 territories; assign the agent to one.
   - [ ] Create a lead; create the same email again -> duplicate warning; "create anyway" works.
   - [ ] Add a visit and a follow-up; follow-ups page shows it; mark it done.
   - [ ] As the agent: sees only own leads and assigned territories; cannot open admin pages (Agents, HubSpot).
4. Reports
   - [ ] Reports page shows numbers matching what you created; CSV downloads; a lead named `=1+1` exports as `'=1+1`.
5. Isolation
   - [ ] Register "Test Co B" in another profile. Co B sees none of Co A's data. Paste a Co A lead URL while signed in as B -> not found.

## C. HubSpot (developer test account 47342453)

1. Upload the project (you run it; I never do)
   - [ ] `cd hubspot/project && hs project validate` -> valid.
   - [ ] `hs project upload` to **47342453**; deploy the build if HubSpot asks.
2. Connect
   - [ ] As Co A admin: HubSpot page -> Connect -> HubSpot consent -> back in the app, status Connected, portal 47342453.
   - [ ] Mapping table shows defaults; save a change.
3. Sync
   - [ ] Create a lead -> within seconds the contact exists in HubSpot with property `hey_agent_lead_id`; lead shows Synced.
   - [ ] Edit the lead -> same HubSpot contact updates (no duplicate). Sync-all re-run creates no duplicates.
   - [ ] Stop the worker, create a lead (stays Queued), restart worker -> it syncs (recovery sweep).
   - [ ] Pause the network briefly during a sync: the job retries and later succeeds (attempts visible on the HubSpot page).
4. App card and App Home
   - [ ] HubSpot -> open a synced contact -> sidebar card "Hey! Agent" shows lead status, agent, visits.
   - [ ] App Home page loads and shows the connection / claim state.
   - [ ] If blank: `hs project logs`, and the API log line `rejected unsigned HubSpot call`.
5. Webhooks and lifecycle
   - [ ] In HubSpot delete a synced contact -> lead becomes un-synced/flagged in Hey! Agent (API log shows the event).
   - [ ] Merge two synced contacts -> lead points to the surviving contact.
   - [ ] Uninstall the app in HubSpot -> within 6 hours the installation turns REVOKED (or force it: restart worker; reconciler logs). Reconnect works.
6. Two portals (the critical test)
   - [ ] Create a second developer test account, upload the project to it (separately, deliberately), connect it to **Co B**.
   - [ ] Same lead email in Co A and Co B -> each syncs only to its own portal; card in each portal shows only that company's data.

## D. Record results

Note anything that fails with: step number, what you saw, API/worker log lines (no tokens). Items marked `[VERIFY]` in docs/HUBSPOT-INTEGRATION.md should be updated with what you observed.

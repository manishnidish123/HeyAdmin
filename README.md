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

## Phase 4: agents and invitations

Manual test (servers running as in Phase 3; Mailpit at http://localhost:8025):

1. Sign in as the company admin and open **Agents** in the sidebar.
2. **Invite agent**: enter an email (try an invalid one first), keep "Field agent", send. A green
   confirmation appears and the address shows under **Pending invitations**.
3. Open the email in Mailpit and click the link. For a new address you see "Join <company>": enter
   a name and a 12+ character password. Then sign in as that person: you land on "My work" and have
   no Agents entry in the sidebar.
4. Back as admin: **Resend** (the old link stops working) and **Revoke** (the link shows "invalid or
   has expired").
5. **Deactivate** the agent (confirm dialog). In the agent's browser the next request loses access;
   **Reactivate** restores it.
6. Invite an email that already has an account in another company: the link asks them to sign in
   first, then shows a "Join" button (only for the matching email).
7. Try to deactivate yourself, or the only admin: the API refuses with a clear message.

Tests: `apps/api/src/test/agents.int.test.ts` (18 tests: permissions, cross-tenant 404s,
single-use and simultaneous accept, expiry, email binding, last-admin guard, audit) and
`apps/web/src/pages/agents.test.tsx`.

## Phase 5: territories

Manual test (as admin unless stated):

1. Open **Territories**, click **New territory**. Try a name of one letter, then a latitude without a
   longitude and radius: both are rejected with inline messages. Create "North Zone" with a name only.
2. Create "South Zone" with latitude 51.5, longitude -0.12, radius 5000 (shows "5.0 km radius").
3. Create "north zone" again: refused as a duplicate name (case-insensitive).
4. Open a territory. **Edit** it, clear the map fields, save. Then **Assign** an agent from the
   dropdown (deactivated and already-assigned people are not offered). **Remove** them again.
5. Sign in as that agent in another browser profile: Territories shows only their assigned
   territories, with no create/edit/delete or colleague details. Typing another territory's URL shows
   "does not exist or you do not have access".
6. Delete a territory (confirm dialog). Deleting one that still has active leads is refused; lead
   management itself arrives in Phase 6, so this is covered by automated tests for now.

Tests: `apps/api/src/test/territories.int.test.ts` (19: validation, unique names, visibility,
agent assignment rules, cross-company isolation, delete guard, audit) and
`apps/web/src/pages/territories.test.tsx` (8).

## Phase 6: leads, visits, follow-ups

Manual test:

1. As admin, open **Leads** > **New lead**. Submit empty (inline errors), then create "Lee Lead" with
   email `lee@example.com`, phone `(555) 010 0100`, a territory and an assignee.
2. Create another lead with the same email in capitals, or the same phone written `555-010-0100`:
   a red warning lists the match. **Create it anyway** saves it.
3. On a lead: change **Status**, **Assigned to**, **Edit** details, and **Log visit** (pick an outcome
   and a follow-up date; a past date is refused). The visit shows under Visits.
4. **Follow-ups** lists the lead, soonest first, with Overdue/Upcoming. Logging a newer visit
   without a follow-up removes it from the list. The dashboard "Follow-ups due" matches.
5. Use the Leads page search (name, company, email, phone digits), status/territory/agent filters
   and paging.
6. Sign in as the field agent: they see only leads assigned to them, can create leads (auto-assigned
   to them, territories limited to theirs) and log visits, but have no Assign or Delete. Creating a
   lead that duplicates a colleague's shows a masked warning ("Sam S.").
7. Delete a lead as admin: it disappears from lists, the dashboard and duplicate checks.

Tests: `apps/api/src/test/leads.int.test.ts` (34) and `apps/web/src/pages/leads.test.tsx` (11).

## Phase 7: HubSpot connection (OAuth)

Automated: `pnpm test` runs the OAuth, claim, refresh and disconnect tests against a fake HubSpot.
Run `pnpm db:setup` once to apply the new migration to your dev database.

Manual test of the real connect flow (your HubSpot developer test account):

1. Put `TOKEN_ENCRYPTION_KEYS=v1:<output of: openssl rand -base64 32>` in `.env` (plus your
   `HUBSPOT_CLIENT_ID/SECRET`). The key is secret; do not commit or share it.
2. For HubSpot's redirect to carry your session, serve the web app and API on the tunnel host: set
   `WEB_URL` to your ngrok URL and `TRUST_PROXY=2` in `.env`, restart the API, run `pnpm dev:api` and `pnpm dev:web`, and start
   `ngrok http 5173 --url https://vilma-superfervent-jerri.ngrok-free.dev` (note: port 5173).
3. Check that the app's redirect URL in HubSpot is `<ngrok URL>/api/v1/hubspot/oauth/callback`.
4. Open the app **via the ngrok URL**, sign in as an admin, and go to **HubSpot** > **Connect HubSpot**.
   Choose your test account and approve. You return to the HubSpot page showing **Connected** and the
   account ID.
5. Cancel on HubSpot's consent screen instead: you return with a "not granted" message and nothing is stored.
6. Click **Disconnect** and confirm: status becomes Not connected. Connect again to confirm it works.
7. As a field agent, the HubSpot page is not in the menu and the API answers 403.

Marketplace-initiated installs (pending claim) are exercised by the automated tests; the App Home
"Finish setup" link that delivers the claim token arrives in Phase 9.

Tests: `apps/api/src/test/hubspot.int.test.ts` (38), `packages/auth` token-crypto unit tests (5) and
`apps/web/src/pages/hubspot.test.tsx` (6).

## Phase 8: syncing leads to HubSpot

Automated: `pnpm test` covers the processor, retries, rate limits, mappings, the two-portal isolation
requirement and a real BullMQ + Redis run (`apps/api/src/test/sync*.int.test.ts`, `packages/sync`).

Manual test with your HubSpot developer test account (this also checks the HubSpot API calls that the
automated tests can only simulate):

1. Add the new scopes to the HubSpot app: from `hubspot/project`, run `hs project upload` **to account
   47342453 only** (`app-hsmeta.json` now requires `crm.schemas.contacts.read/write`). Then reconnect:
   HubSpot page > Disconnect > Connect HubSpot, and approve the new permissions.
2. Start everything in three terminals: `pnpm dev:api`, `pnpm dev:worker` and `pnpm dev:web` (with
   `docker compose up -d`, `pnpm db:setup` and the ngrok setup from Phase 7).
3. Create a lead (name, email, phone, company, city). Within a few seconds the HubSpot page shows it as
   **Sent**; in HubSpot, **Contacts** has the new contact, with a **Hey! Agent** property group (lead ID,
   status, source, assigned agent, territory).
4. Edit the lead's status: the contact's _Hey! Agent lead status_ updates. Edit the first name in HubSpot,
   then in Hey! Agent: HubSpot's name is kept ("only if empty" rule).
5. HubSpot page > Field mapping: change a rule to _Always overwrite_, save, edit the lead, and see it apply.
6. Delete the contact in HubSpot, edit the lead: a new contact appears.
7. Stop the worker (Ctrl+C) and create two leads: they stay **Waiting**. Restart the worker and they send.
   **Sync all leads** re-sends everything.
8. To see a failure: map a field to a property that does not exist (for example `nope_x`), save, edit a
   lead: the job shows **Failed** with HubSpot's message and a **Retry** button. Fix the mapping and retry.

Tests added: `sync.int.test.ts` (30), `sync-queue.int.test.ts` (3), `packages/sync` unit (11),
`hubspot.test.tsx` web (+2).

## Phase 9: HubSpot App Home and contact card

Automated: signature unit tests (`packages/hubspot-client`), 12 API tests (`extension.int.test.ts`: signatures,
two-company card isolation, notes never exposed, Marketplace claim flow), and `tsc` + ESLint + `hs project validate`
for the HubSpot UI code (run `npm install` in `hubspot/project/src/app/cards` and `.../pages` first, then `npx tsc --noEmit`
and `npx eslint .` in each).

Manual test in your developer test account (HubSpot UI can only be checked inside HubSpot):

1. From `hubspot/project`, run `hs project upload` **to account 47342453 only**. Open the build in HubSpot if it asks to
   deploy. (`hs project dev` is not needed.)
2. Run `docker compose up -d`, `pnpm dev:api`, `pnpm dev:worker`, `pnpm dev:web` and your ngrok tunnel (see Phase 7).
   The card and page call `https://vilma-superfervent-jerri.ngrok-free.dev/api/v1/hubspot/extension/...`, so the tunnel
   must point at the API for these calls: `ngrok http 5173` works because Vite proxies `/api` to the API.
3. Make sure a lead has synced (Phase 8) so a HubSpot contact exists, and log a visit on that lead.
4. In HubSpot, open that contact. Choose **Customize** on the record, add a card, filter the library by **App**, pick
   **Hey! Agent**, save. The sidebar card shows the lead name, sync status, status, assigned agent, territory, the next
   follow-up and recent visits, with an **Open in Hey! Agent** link. Visit notes are not shown.
5. Open a contact that was created in HubSpot (not from Hey! Agent): "Not a Hey! Agent lead".
6. Open the Hey! Agent app page in HubSpot (the app's **Home** page): it shows your workspace name, synced / waiting /
   failed counts and links back to Hey! Agent.
7. Disconnect HubSpot in Hey! Agent and reload the card: "Hey! Agent is not connected". Reconnect afterwards.
8. If something is blank, `hs project logs` shows UI extension errors, and the API log shows `rejected unsigned HubSpot call`
   if a signature did not verify (check `HUBSPOT_CLIENT_SECRET` and `PUBLIC_API_URL`).

The Marketplace "pending install" screen (**Get setup link**) needs a real Marketplace-style install, so it is covered by
the automated tests for now.

## Phase 10: reports, webhooks and lifecycle

Automated: `pnpm test` (reports 13, webhooks and daily check 14, real BullMQ webhook queue 1, web 4, signatures 6 more unit tests).

Manual test:

1. **Reports.** Sign in as an admin: open **Reports**. Pick each report (leads by agent, territory, status; visits; follow-ups;
   HubSpot sync problems). Set a **From**/**To** date and see the numbers change; a From after To shows a warning. Click
   **Export CSV**: a file downloads and opens in Excel/Sheets. Sign in as a field agent: the menu has Reports, the numbers
   cover only your leads and visits, and "HubSpot sync problems" is not listed.
2. **Webhook subscription.** `hubspot/project` now has `src/app/webhooks/webhooks-hsmeta.json` (contact deleted and contact
   merged). Run `hs project upload` **to account 47342453 only** (and deploy the build if asked), keep `pnpm dev:api`,
   `pnpm dev:worker`, `pnpm dev:web` and the ngrok tunnel running.
3. In HubSpot, **delete** the contact of a lead that has synced. Within about a minute the lead in Hey! Agent shows
   **Not synced** and the contact card no longer finds it; edit the lead and a new contact is created. In HubSpot,
   **merge** two synced contacts: both leads now link to the surviving contact.
4. **Uninstall detection.** In HubSpot go to Settings > Integrations > Connected apps > Hey! Agent > Uninstall. HubSpot sends
   no event for this, so within 6 hours (or immediately after you restart `pnpm dev:worker`, which runs the check at start)
   the HubSpot page in Hey! Agent shows **Access revoked**. Click **Connect HubSpot** to reconnect.
5. If webhooks do not arrive: `hs project logs`, and the API log line `rejected unsigned HubSpot webhook` means the signature
   did not verify (check `HUBSPOT_CLIENT_SECRET` and `PUBLIC_API_URL`).

## Phase 11: security hardening, E2E, deployment

What is new: strict API security headers, per-IP rate limits on the whole API and on HubSpot routes, request IDs plus an access
log, production start-up guard rails, `DB_POOL_MAX`, Playwright end-to-end tests, a load-test script, Docker images, a
single-host production-image rehearsal, CI jobs (audit, e2e, image builds), Dependabot, and
[docs/PENTEST-CHECKLIST.md](docs/PENTEST-CHECKLIST.md).

### Manual test steps

1. **Quality gates:** `pnpm lint && pnpm format:check && pnpm typecheck && pnpm test` (security tests are in
   `apps/api/src/test/security.int.test.ts`).
2. **Headers:** `pnpm dev:api`, then `curl -i http://localhost:3003/api/v1/me` -> 401, with `content-security-policy`,
   `cache-control: no-store`, `x-request-id`, and no `access-control-*` or `x-powered-by`.
3. **Rate limit:** start the API with `API_RATE_LIMIT_PER_MINUTE=5`, run `curl` against `/api/v1/me` six times -> the sixth is 429.
4. **End-to-end:** `pnpm infra:up && pnpm db:setup`, then `E2E_CHANNEL=chrome pnpm e2e` (uses your installed Chrome; in CI the
   bundled Chromium is installed with `pnpm exec playwright install chromium`). It signs up two companies, reads the
   verification email from Mailpit, creates a lead, and checks company B cannot see it. It writes to your dev database with
   unique emails.
5. **Load test:** start the API with `API_RATE_LIMIT_PER_MINUTE=10000000 DB_POOL_MAX=20`, then `pnpm load:test --duration 30 --concurrency 20`.
6. **Production images:** follow "Rehearsal on one machine" in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
7. **Pen-test checklist:** walk through [docs/PENTEST-CHECKLIST.md](docs/PENTEST-CHECKLIST.md) section 8-9 against staging when it exists.

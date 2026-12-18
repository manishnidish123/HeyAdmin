# Hey! Agent — Roadmap & risks

## Phases (each needs approval before the next)

| Phase | Scope                                                                                              | Exit criteria                                      |
| ----- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| 0     | Research, architecture, docs                                                                       | This review                                        |
| 1     | Monorepo, Docker, lint/type/test tooling, CI, HubSpot CLI project scaffold via `hs project create` | `pnpm lint/typecheck/test` green; compose up works |
| 2     | Prisma schema + migrations, RLS, auth, onboarding skeleton, RBAC                                   | Cross-tenant test suite green                      |
| 3     | Design system, app shell, dashboard (real data), landing page                                      | a11y checks, responsive                            |
| 4     | Agent management + invitations                                                                     | tests                                              |
| 5     | Territories                                                                                        | tests                                              |
| 6     | Leads, duplicates, visits, follow-ups                                                              | tests                                              |
| 7     | HubSpot public app + OAuth (both install flows)                                                    | OAuth tests, token refresh tests                   |
| 8     | BullMQ sync, mappings, retries                                                                     | Two-portal critical test passes                    |
| 9     | App Home + contact app card                                                                        | verified in test portal                            |
| 10    | Reports, webhooks, lifecycle events                                                                | tests                                              |
| 11    | Security hardening, E2E, deployment                                                                | pen-test checklist, load test                      |
| 12    | Marketplace listing prep                                                                           | checklist complete                                 |

Per feature: lint → typecheck → tests → docs → manual test steps.

## Risks & mitigations

| Risk                                                | Mitigation                                                                               |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Cross-tenant leak                                   | RLS + composite FKs + service contexts + dedicated test suite                            |
| Marketplace install without `state`                 | Pending-installation claim flow (D3)                                                     |
| Uninstall not detected                              | Lifecycle journal subscription [VERIFY] + `invalid_grant` handling + daily introspection |
| Token theft                                         | Envelope encryption, KMS, redaction, no browser exposure                                 |
| HubSpot rate limits / <95% success                  | Per-portal limiter, batching, skip-invalid, backoff                                      |
| Duplicate contacts                                  | Unique `hey_agent_lead_id` upsert, idempotency keys, no search-then-create               |
| Platform version drift (2025.2/2026.03/2026.09)     | Pin from `hs project create` output; track changelog                                     |
| Beta/unstable APIs (webhooks journal naming)        | Confirm stability before certification                                                   |
| Marketplace thresholds (installs/reviews)           | Launch as private/allowlisted distribution first; list when ready                        |
| Webhook signature pitfalls (raw body, URI decoding) | Dedicated verifier with HubSpot's test vectors                                           |
| Property-schema scope refused by customer           | Optional scope + fallback to mapping existing properties                                 |
| Compliance claims                                   | None made; legal review before launch                                                    |
| Solo-dev scope creep                                | Phase gating; defer subscriptions/billing                                                |

## Local environment

Node 22 ✔ (v22.23.2). Needed: pnpm, Docker Desktop, HubSpot CLI ≥ 7.6.0, Git, two HubSpot developer test accounts, ngrok account with a reserved domain (dev tunnel). Production target: DigitalOcean (Phase 11).

# Hey! Agent — Database design (Phase 0)

PostgreSQL 16 + Prisma. Models below are the _design_; the Prisma schema and migrations are created in Phase 2.

## ER diagram

```mermaid
erDiagram
  Tenant ||--o{ TenantMember : has
  User ||--o{ TenantMember : joins
  Tenant ||--o{ Invitation : issues
  Tenant ||--o{ Territory : owns
  Territory ||--o{ AgentTerritory : assigns
  TenantMember ||--o{ AgentTerritory : "assigned to"
  Tenant ||--o{ Lead : owns
  Territory ||--o{ Lead : contains
  TenantMember ||--o{ Lead : "assigned agent"
  Lead ||--o{ Visit : has
  Tenant ||--o| HubSpotInstallation : "connects (one active)"
  HubSpotInstallation ||--|| OAuthCredential : secures
  Tenant ||--o{ PropertyMapping : configures
  Lead ||--o{ SyncJob : "synced by"
  SyncJob ||--o{ SyncLog : records
  Tenant ||--o{ AuditLog : audits
  Tenant ||--o| Subscription : "future"
```

## Models

All tenant-owned tables: `id` (uuid v7/cuid), `tenant_id` (NOT NULL, FK → Tenant, indexed), `created_at`, `updated_at`; `deleted_at` where marked (soft delete).

| Model                                           | Notes                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Tenant**                                      | `name`, `slug` (unique), `status` (ACTIVE/SUSPENDED/DELETING), `settings` JSON (duplicate-detection identifiers, timezone). Not RLS-scoped by `tenant_id`; policy on `id`.                                                                                                                                                                                                                             |
| **User**                                        | Global identity: `email` (citext, unique), `password_hash`, `email_verified_at`, `is_platform_admin`, `status`, failed-login counters. No tenant_id (a person may belong to several tenants).                                                                                                                                                                                                          |
| **TenantMember**                                | `(tenant_id, user_id)` unique; `role` (COMPANY_ADMIN/FIELD_AGENT), `status` (ACTIVE/DEACTIVATED), profile fields. _The agent entity._ Soft delete.                                                                                                                                                                                                                                                     |
| **Invitation**                                  | `email`, `role`, `token_hash` (never raw token), `expires_at`, `accepted_at`, `invited_by`.                                                                                                                                                                                                                                                                                                            |
| **Territory**                                   | `name` (unique per tenant among non-deleted), `description`, `center_lat/lng`, `radius_m` or `boundary` JSON, soft delete. Delete blocked while active leads reference it.                                                                                                                                                                                                                             |
| **AgentTerritory**                              | `(tenant_id, member_id, territory_id)` unique. Composite FKs ensure member and territory share the tenant.                                                                                                                                                                                                                                                                                             |
| **Lead**                                        | Customer/lead record: names, email, phone, `phone_normalized`, `email_normalized`, company, address fields, `territory_id`, `assigned_member_id`, `status`, `source`, `notes`, `dedupe_key`, `hubspot_contact_id`, `sync_status`, `last_synced_at`. Soft delete. Partial unique index on `(tenant_id, dedupe_key)` where `deleted_at IS NULL` **when tenant policy enforces it**; otherwise soft-warn. |
| **Visit**                                       | `lead_id`, `member_id`, `visited_at`, `outcome`, `notes`, `next_follow_up_at`. Index `(tenant_id, next_follow_up_at)`.                                                                                                                                                                                                                                                                                 |
| **HubSpotInstallation**                         | `tenant_id`, `portal_id` (bigint), `hublet`, `status` (ACTIVE/DISCONNECTED/REVOKED/ERROR), `scopes[]`, `connected_by`, `installed_at`, `disconnected_at`. **Partial unique index on `portal_id` WHERE status = ACTIVE** (one portal ↔ one tenant) and unique active installation per tenant.                                                                                                           |
| **PendingInstallation**                         | Platform-level (no tenant_id): Marketplace-initiated install awaiting claim. `portal_id`, encrypted tokens, `claim_token_hash`, `expires_at`. Deleted on claim or expiry.                                                                                                                                                                                                                              |
| **OAuthCredential**                             | Separate table, 1:1 with installation. `access_token_enc`, `refresh_token_enc`, `access_expires_at`, `enc_key_id`, `data_key_wrapped`, `refresh_lock_version`. Never selected by default; no API serializer touches it. Stricter DB grants.                                                                                                                                                            |
| **OAuthState**                                  | `state_hash`, `tenant_id`, `user_id`, `expires_at` (10 min), `consumed_at`. Single-use.                                                                                                                                                                                                                                                                                                                |
| **PropertyMapping**                             | `(tenant_id, local_field)` unique → `hubspot_property`, `direction`, `overwrite_policy` (NEVER/IF_EMPTY/ALWAYS), `enabled`.                                                                                                                                                                                                                                                                            |
| **SyncJob**                                     | `lead_id`, `idempotency_key` (unique per tenant), `status`, `attempts`, `next_attempt_at`, `bullmq_job_id`, `last_error_code`.                                                                                                                                                                                                                                                                         |
| **SyncLog**                                     | Append-only per attempt: `sync_job_id`, `http_status`, `hubspot_correlation_id`, redacted `error`, `duration_ms`. Retention-pruned.                                                                                                                                                                                                                                                                    |
| **AuditLog**                                    | Append-only: `actor_user_id`, `action`, `entity`, `entity_id`, `ip`, `metadata` (redacted).                                                                                                                                                                                                                                                                                                            |
| **Subscription**                                | Future milestone: plan, status, seat limit.                                                                                                                                                                                                                                                                                                                                                            |
| **Session / PasswordReset / EmailVerification** | Auth support tables (Session has `user_id`, `active_tenant_id`, `expires_at`, `revoked_at`).                                                                                                                                                                                                                                                                                                           |

## Constraints & indexes (highlights)

- Composite FKs `(tenant_id, x_id)` → parent `(tenant_id, id)` on all child references, so cross-tenant references are impossible at DB level.
- Indexes: `Lead(tenant_id, status)`, `(tenant_id, assigned_member_id)`, `(tenant_id, territory_id)`, `(tenant_id, email_normalized)`, `(tenant_id, phone_normalized)`; `Visit(tenant_id, lead_id)`; `SyncJob(tenant_id, status)`.
- Cascades: Tenant deletion cascades via a controlled purge job (not `ON DELETE CASCADE` on every table) so deletion is auditable and resumable.

## Row-Level Security

- App connects as role `heyagent_app` (not owner, no BYPASSRLS).
- Each tenant table: `ENABLE` + `FORCE ROW LEVEL SECURITY`; policy `USING (tenant_id = current_setting('app.tenant_id')::uuid)` and same `WITH CHECK`.
- Unset setting ⇒ zero rows (use `current_setting('app.tenant_id', true)` + NULL-safe comparison).
- Platform admin and migrations use separate roles; platform-admin queries are explicit and audited.
- RLS integration tests run against real Postgres in CI.

## Phase 4 additions

Migration `20261222000000_invitation_token_lookup`: two SELECT policies for token-based invitation
lookup (see SECURITY.md) and a partial unique index allowing one pending invitation per
`(tenantId, lower(email))`.

## Phase 7 additions

Migration `20261223000000_hubspot_portal_lookup`: SELECT policy `installation_by_portal` on
`hubspot_installations`, allowing rows with status ACTIVE whose `portalId` equals the transaction-local
`app.hubspot_portal_id` (set by `withPortal`). It exists so webhooks and App Home requests, which
arrive knowing only a portal ID, can find the owning company. `oauth_credentials` has no such policy.

## Phase 8 additions

Migration `20261224000000_stale_sync_jobs`: function `app_list_stale_sync_jobs(older_than_seconds,
max_rows)`, `SECURITY DEFINER` with `row_security = off`, executable by `heyagent_app`. It returns only
`(tenant_id, job_id)` for QUEUED jobs that have waited too long, so the worker's sweep can re-enqueue
jobs the queue lost (API saved the job, Redis was down) without any cross-tenant table access. The
owner role that runs migrations must bypass RLS (superuser, or `BYPASSRLS`); otherwise the function
errors instead of silently returning nothing. No new tables: Phase 2 already had `property_mappings`,
`sync_jobs` and `sync_logs`.

Behaviour of the existing tables: `property_mappings` stores only overrides (one row per field the
company changed; the rest come from code defaults). `sync_jobs.attempts` counts failed sends
(rate-limit waits are free); `sync_logs` gets one row per attempt with a redacted error.

## Phase 10 additions

Migration `20261225000000_active_installations`: function `app_list_active_installations(max_rows)` (`SECURITY DEFINER`,
`row_security = off`, executable by `heyagent_app`) returning only the tenant IDs that have an ACTIVE HubSpot installation.
The worker's connection check uses it to visit each company, then does everything else through `withTenant`. Like
`app_list_stale_sync_jobs` (Phase 8) it needs a migration owner that bypasses RLS. No new tables. New audit actions:
`report.exported`, `hubspot.contact_deleted`, `hubspot.contact_merged`, `hubspot.revoked`.

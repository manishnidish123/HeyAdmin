-- Row-level security, partial unique indexes, same-tenant guards and app-role grants.
-- Hand-written: Prisma cannot express these. See docs/SECURITY.md and docs/DATABASE.md.

-- ── Application role ────────────────────────────────────────────────────────────────
-- NOLOGIN here; credentials are set outside migrations by `pnpm db:setup-roles`.
-- NOBYPASSRLS is essential: superusers and BYPASSRLS roles skip row-level security.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'heyagent_app') THEN
    CREATE ROLE heyagent_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;

-- ── Context helpers (set per transaction by the application) ───────────────────────
-- Return NULL when unset, so policies match zero rows instead of erroring.
CREATE FUNCTION app_tenant_id() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;

CREATE FUNCTION app_user_id() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

-- ── Partial unique indexes ─────────────────────────────────────────────────────────
-- Territory names are unique per tenant among non-deleted rows (case-insensitive).
CREATE UNIQUE INDEX territories_tenant_name_active
  ON territories ("tenantId", lower(name)) WHERE "deletedAt" IS NULL;

-- One portal <-> one tenant: a HubSpot portal can be ACTIVE for only one tenant,
-- and a tenant has at most one ACTIVE installation.
CREATE UNIQUE INDEX hubspot_installations_portal_active
  ON hubspot_installations ("portalId") WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX hubspot_installations_tenant_active
  ON hubspot_installations ("tenantId") WHERE status = 'ACTIVE';

-- ── Same-tenant guards for nullable references ─────────────────────────────────────
-- Required references use composite FKs. Nullable ones (lead.territory_id,
-- lead.assigned_member_id) cannot, so a trigger rejects cross-tenant pointers.
-- SECURITY DEFINER so the check sees the true owner of the referenced row.
CREATE FUNCTION leads_same_tenant_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
BEGIN
  IF NEW."territoryId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM territories t WHERE t.id = NEW."territoryId" AND t."tenantId" = NEW."tenantId"
  ) THEN
    RAISE EXCEPTION 'lead.territory_id references a territory of another tenant'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW."assignedMemberId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM tenant_members m WHERE m.id = NEW."assignedMemberId" AND m."tenantId" = NEW."tenantId"
  ) THEN
    RAISE EXCEPTION 'lead.assigned_member_id references a member of another tenant'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER leads_same_tenant_guard
  BEFORE INSERT OR UPDATE OF "tenantId", "territoryId", "assignedMemberId" ON leads
  FOR EACH ROW EXECUTE FUNCTION leads_same_tenant_guard();

-- ── Row-level security ────────────────────────────────────────────────────────────
-- FORCE applies the policies to the table owner too (superusers still bypass, which is
-- why the app and the isolation tests connect as heyagent_app).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'tenant_members', 'invitations', 'territories', 'agent_territories', 'leads', 'visits',
    'hubspot_installations', 'oauth_credentials', 'property_mappings', 'sync_jobs', 'sync_logs',
    'subscriptions'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING ("tenantId" = app_tenant_id()) WITH CHECK ("tenantId" = app_tenant_id())',
      t
    );
  END LOOP;
END
$$;

-- A user can always list their own memberships (needed at login, before a tenant is chosen).
CREATE POLICY member_self_read ON tenant_members FOR SELECT USING ("userId" = app_user_id());

-- tenants: the active tenant, plus any tenant the current user is a member of (read-only).
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenants
  USING (id = app_tenant_id()) WITH CHECK (id = app_tenant_id());
CREATE POLICY tenant_member_read ON tenants FOR SELECT USING (
  EXISTS (SELECT 1 FROM tenant_members m WHERE m."tenantId" = tenants.id AND m."userId" = app_user_id())
);

-- audit_logs: append-only. Tenant-less events (e.g. failed logins) may be inserted but
-- are not readable through the app role.
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_select ON audit_logs FOR SELECT USING ("tenantId" = app_tenant_id());
CREATE POLICY audit_insert ON audit_logs FOR INSERT
  WITH CHECK ("tenantId" IS NULL OR "tenantId" = app_tenant_id());

-- ── Grants ────────────────────────────────────────────────────────────────────────
GRANT USAGE ON SCHEMA public TO heyagent_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO heyagent_app;
-- Append-only tables: no UPDATE/DELETE for the app role (audit) or no UPDATE (sync logs,
-- which a retention job may delete).
REVOKE UPDATE, DELETE ON audit_logs FROM heyagent_app;
REVOKE UPDATE ON sync_logs FROM heyagent_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO heyagent_app;

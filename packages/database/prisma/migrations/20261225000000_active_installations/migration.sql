-- The worker's daily check that HubSpot still honours each connection (HubSpot sends no uninstall
-- webhook to project apps) must visit every company with an ACTIVE installation. Row-level security
-- hides other tenants from the app role, so this narrow function returns only the tenant IDs.
CREATE FUNCTION app_list_active_installations(max_rows integer)
RETURNS TABLE (tenant_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
SET row_security = off
AS $$
  SELECT "tenantId" FROM hubspot_installations WHERE status = 'ACTIVE' ORDER BY "tenantId" LIMIT max_rows
$$;

REVOKE ALL ON FUNCTION app_list_active_installations(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_list_active_installations(integer) TO heyagent_app;

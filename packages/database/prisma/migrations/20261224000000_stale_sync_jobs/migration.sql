-- The worker's recovery sweep must find QUEUED sync jobs across all tenants (for example when the
-- API saved a job but Redis was down). Row-level security hides other tenants from the app role, so
-- this one narrow function runs as its owner and returns only (tenantId, jobId) pairs: no lead
-- data, no payloads. Everything the worker does with a job still goes through withTenant.
CREATE FUNCTION app_list_stale_sync_jobs(older_than_seconds integer, max_rows integer)
RETURNS TABLE (tenant_id uuid, job_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
SET row_security = off
AS $$
  SELECT "tenantId", "id"
  FROM sync_jobs
  WHERE status = 'QUEUED'
    AND "updatedAt" < now() - make_interval(secs => older_than_seconds)
    AND ("nextAttemptAt" IS NULL OR "nextAttemptAt" <= now())
  ORDER BY "updatedAt"
  LIMIT max_rows
$$;

REVOKE ALL ON FUNCTION app_list_stale_sync_jobs(integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_list_stale_sync_jobs(integer, integer) TO heyagent_app;

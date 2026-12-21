-- Resolve portal -> tenant without a tenant context (OAuth callback, signed extension calls,
-- webhooks). Visible only while the transaction sets app.hubspot_portal_id, and only for the
-- ACTIVE installation of that one portal. Everything else still needs the tenant context.
CREATE POLICY installation_by_portal ON hubspot_installations FOR SELECT
  USING (
    status = 'ACTIVE'
    AND "portalId" = nullif(current_setting('app.hubspot_portal_id', true), '')::bigint
  );

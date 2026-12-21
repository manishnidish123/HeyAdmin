-- An invitee has no tenant context yet, so the normal tenant_isolation policy hides their
-- invitation. These policies let ONE invitation (and its tenant's name/status) be read when
-- the caller proves knowledge of the token: the application sets
-- app.invitation_token_hash = sha256(token) for the transaction. The raw token is a 256-bit
-- secret, so the hash cannot be guessed. Works whatever role owns the tables (no SECURITY
-- DEFINER, no reliance on the owner bypassing RLS).
CREATE POLICY invitation_by_token ON invitations FOR SELECT
  USING ("tokenHash" = nullif(current_setting('app.invitation_token_hash', true), ''));

CREATE POLICY tenant_by_invitation_token ON tenants FOR SELECT
  USING (id IN (
    SELECT "tenantId" FROM invitations
    WHERE "tokenHash" = nullif(current_setting('app.invitation_token_hash', true), '')
  ));

-- One pending invitation per email per tenant (re-inviting replaces the old one).
CREATE UNIQUE INDEX invitations_tenant_email_pending
  ON invitations ("tenantId", lower(email)) WHERE "acceptedAt" IS NULL;

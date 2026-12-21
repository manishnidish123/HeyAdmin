import type { TokenCipher } from '@hey-agent/auth';
import { withTenant, type Database } from '@hey-agent/database';
import { HubSpotApiError, type HubSpotOAuthClient } from './oauth';

/** Refresh when the access token has less than this left. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

export class NotConnectedError extends Error {
  constructor() {
    super('HubSpot is not connected for this workspace');
    this.name = 'NotConnectedError';
  }
}
/** HubSpot revoked access (uninstalled, token revoked). The installation is marked REVOKED. */
export class ConnectionRevokedError extends Error {
  constructor() {
    super('HubSpot access was revoked');
    this.name = 'ConnectionRevokedError';
  }
}

export const credentialAad = (installationId: string) => `cred:${installationId}`;

export interface TokenManager {
  /**
   * Returns a valid access token for the tenant's ACTIVE installation, refreshing it first if it
   * is near expiry. Safe under concurrency: refreshes are serialised by a row lock, so two
   * workers never spend the same refresh token twice.
   */
  getAccessToken(tenantId: string): Promise<{ accessToken: string; portalId: bigint }>;
}

type Outcome =
  | { kind: 'ok'; accessToken: string; portalId: bigint }
  | { kind: 'revoked' }
  | { kind: 'not-connected' };

export function createTokenManager(deps: {
  db: Database;
  cipher: TokenCipher;
  oauth: HubSpotOAuthClient;
  now?: () => Date;
}): TokenManager {
  const { db, cipher, oauth } = deps;
  const now = deps.now ?? (() => new Date());

  return {
    async getAccessToken(tenantId) {
      const outcome = await withTenant(
        db,
        { tenantId },
        async (tx): Promise<Outcome> => {
          const installation = await tx.hubSpotInstallation.findFirst({
            where: { tenantId, status: 'ACTIVE' },
            select: { id: true, portalId: true },
          });
          if (!installation) return { kind: 'not-connected' };

          // Row lock: concurrent callers wait here, then see the refreshed credential.
          await tx.$queryRaw`SELECT id FROM oauth_credentials WHERE "installationId" = ${installation.id}::uuid FOR UPDATE`;
          const credential = await tx.oAuthCredential.findUnique({
            where: { installationId: installation.id },
          });
          if (!credential) return { kind: 'not-connected' };

          const aad = credentialAad(installation.id);
          const tokens = cipher.openTokens(credential, aad);
          const fresh = credential.accessExpiresAt.getTime() - now().getTime() > REFRESH_MARGIN_MS;
          if (fresh && !cipher.needsRotation(credential))
            return { kind: 'ok', accessToken: tokens.accessToken, portalId: installation.portalId };

          if (fresh) {
            // Key rotation only: re-seal under the current key, no HubSpot call needed.
            await tx.oAuthCredential.update({
              where: { id: credential.id },
              data: { ...cipher.sealTokens(tokens, aad), refreshLockVersion: { increment: 1 } },
            });
            return { kind: 'ok', accessToken: tokens.accessToken, portalId: installation.portalId };
          }

          let refreshed;
          try {
            refreshed = await oauth.refresh(tokens.refreshToken);
          } catch (err) {
            if (err instanceof HubSpotApiError && err.isGrantRevoked) {
              // Persist the revocation. Throwing here would roll it back, so return instead.
              await tx.oAuthCredential.delete({ where: { id: credential.id } });
              await tx.hubSpotInstallation.update({
                where: { id: installation.id },
                data: { status: 'REVOKED', disconnectedAt: now() },
              });
              return { kind: 'revoked' };
            }
            throw err; // transient: leave everything as it was and let the caller retry
          }
          await tx.oAuthCredential.update({
            where: { id: credential.id },
            data: {
              ...cipher.sealTokens(
                {
                  accessToken: refreshed.accessToken,
                  // HubSpot may or may not rotate the refresh token; keep the old one if absent.
                  refreshToken: refreshed.refreshToken || tokens.refreshToken,
                },
                aad,
              ),
              accessExpiresAt: new Date(now().getTime() + refreshed.expiresIn * 1000),
              refreshLockVersion: { increment: 1 },
            },
          });
          return {
            kind: 'ok',
            accessToken: refreshed.accessToken,
            portalId: installation.portalId,
          };
        },
        // Holds a row lock across one HubSpot round trip (client timeout is 10 s).
        { timeoutMs: 20_000 },
      );

      if (outcome.kind === 'not-connected') throw new NotConnectedError();
      if (outcome.kind === 'revoked') throw new ConnectionRevokedError();
      return { accessToken: outcome.accessToken, portalId: outcome.portalId };
    },
  };
}

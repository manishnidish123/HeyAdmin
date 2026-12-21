import { TokenCipher } from '@hey-agent/auth';
import type { Env } from '@hey-agent/config';
import type { Database } from '@hey-agent/database';
import { HubSpotOAuthClient } from './oauth';
import { createTokenManager, type TokenManager } from './token-manager';

export * from './oauth';
export * from './signature';
export * from './token-manager';

export interface HubSpotServices {
  oauth: HubSpotOAuthClient;
  cipher: TokenCipher;
  tokens: TokenManager;
}

/**
 * Builds the HubSpot services from the environment, or returns null when the app is not
 * configured (no client credentials or no encryption key). Callers turn null into a clear 503.
 * Shared by the API and the worker so both use the same refresh logic.
 */
export function createHubSpotServices(env: Env, db: Database): HubSpotServices | null {
  if (!env.HUBSPOT_CLIENT_ID || !env.HUBSPOT_CLIENT_SECRET || !env.TOKEN_ENCRYPTION_KEYS)
    return null;
  const oauth = new HubSpotOAuthClient({
    clientId: env.HUBSPOT_CLIENT_ID,
    clientSecret: env.HUBSPOT_CLIENT_SECRET,
    apiBaseUrl: env.HUBSPOT_API_BASE_URL,
    appBaseUrl: env.HUBSPOT_APP_BASE_URL,
  });
  const cipher = TokenCipher.fromSpec(env.TOKEN_ENCRYPTION_KEYS);
  return { oauth, cipher, tokens: createTokenManager({ db, cipher, oauth }) };
}

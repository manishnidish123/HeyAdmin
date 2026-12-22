import type { Logger } from 'pino';
import type { Env } from '@hey-agent/config';
import type { Database } from '@hey-agent/database';
import type { HubSpotServices } from '@hey-agent/hubspot-client';
import type { SyncQueue, WebhookQueue } from '@hey-agent/sync';
import type { EmailProvider } from './email/provider';

/** Everything the app needs, injected so tests can supply a test database and fake email. */
export interface AppDeps {
  db: Database;
  env: Env;
  email: EmailProvider;
  logger: Logger;
  /** HubSpot OAuth/token services; null when the integration is not configured. */
  hubspot?: HubSpotServices | null;
  /** Queue the worker consumes. Optional: without it, jobs wait in the database for the sweeper. */
  syncQueue?: SyncQueue;
  /** Queue for HubSpot webhook batches; without it the webhook endpoint answers 503 so HubSpot retries. */
  webhookQueue?: WebhookQueue;
  /** Per-IP limits for auth endpoints. Tests raise these. */
  authRateLimit?: { windowMs: number; limit: number };
  /** Overrides the per-IP limits for the whole API / for signed HubSpot calls (tests). */
  rateLimits?: { api?: number; hubspot?: number; windowMs?: number };
}

export interface AuthContext {
  userId: string;
  sessionId: string;
  isPlatformAdmin: boolean;
}

export interface TenantAccess {
  tenantId: string;
  memberId: string;
  role: 'COMPANY_ADMIN' | 'FIELD_AGENT';
}

declare global {
  // Express documents this global namespace as the way to add properties to Request.
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Request ID (also returned as the x-request-id header). */
      id?: string;
      auth?: AuthContext;
      tenant?: TenantAccess;
      /** Raw request body bytes (set by the JSON parser), for signature checks. */
      rawBody?: Buffer;
      /** Set by the HubSpot signature check; the only trustworthy source of the portal ID. */
      hubspotPortalId?: bigint;
    }
  }
}

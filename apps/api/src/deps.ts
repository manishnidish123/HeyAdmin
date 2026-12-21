import type { Logger } from 'pino';
import type { Env } from '@hey-agent/config';
import type { Database } from '@hey-agent/database';
import type { EmailProvider } from './email/provider';

/** Everything the app needs, injected so tests can supply a test database and fake email. */
export interface AppDeps {
  db: Database;
  env: Env;
  email: EmailProvider;
  logger: Logger;
  /** Per-IP limits for auth endpoints. Tests raise these. */
  authRateLimit?: { windowMs: number; limit: number };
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
      auth?: AuthContext;
      tenant?: TenantAccess;
    }
  }
}

import { randomUUID } from 'node:crypto';
import { pino } from 'pino';
import request from 'supertest';
import type { Express } from 'express';
import { hashPassword } from '@hey-agent/auth';
import { parseEnv } from '@hey-agent/config';
import { createDatabase, type Database } from '@hey-agent/database';
import { createHubSpotServices } from '@hey-agent/hubspot-client';
import type { SyncQueue, WebhookQueue } from '@hey-agent/sync';
import { createApp } from '../app';
import type { AppDeps } from '../deps';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET } from './fake-hubspot';
import type { EmailMessage, EmailProvider } from '../email/provider';
import { testDbUrls } from '../../../../test/db-urls';

export const ORIGIN = 'http://localhost:5173';
export const PASSWORD = 'correct horse battery staple';

/** Records emails instead of sending them. */
export class FakeEmail implements EmailProvider {
  sent: EmailMessage[] = [];
  async send(message: EmailMessage): Promise<void> {
    this.sent.push(message);
  }
  to(address: string): EmailMessage[] {
    return this.sent.filter((m) => m.to === address);
  }
  /** Extracts the single-use token from the most recent email to `address`. */
  tokenFor(address: string): string {
    const last = this.to(address).at(-1);
    const match = last?.text.match(/token=([A-Za-z0-9_-]+)/);
    if (!match?.[1]) throw new Error(`no token email sent to ${address}`);
    return match[1];
  }
}

export interface TestContext {
  app: Express;
  /** Restricted role, as the application uses it. */
  db: Database;
  /** Owner/superuser, for seeding and inspection only (bypasses RLS). */
  owner: Database;
  email: FakeEmail;
  /** The exact dependencies the app was built with (HubSpot services, env, ...). */
  deps: AppDeps;
  close(): Promise<void>;
}

export const TEST_ENCRYPTION_KEY = `v1:${Buffer.alloc(32, 7).toString('base64')}`;

export function createTestContext(
  authRateLimit = { windowMs: 60_000, limit: 10_000 },
  /** Pass a FakeHubSpot base URL to enable the HubSpot integration against the fake. */
  hubspotBaseUrl?: string,
  /** Queue that receives sync jobs (tests use an in-memory one). */
  syncQueue?: SyncQueue,
  /** Queue that receives HubSpot webhook batches. */
  webhookQueue?: WebhookQueue,
  /** Extra dependency overrides (e.g. tighter rate limits). */
  extras: Partial<AppDeps> = {},
): TestContext {
  const { appUrl, ownerUrl } = testDbUrls();
  const db = createDatabase(appUrl);
  const owner = createDatabase(ownerUrl);
  const email = new FakeEmail();
  const env = parseEnv({
    NODE_ENV: 'test',
    PUBLIC_API_URL: 'https://api.test.example',
    WEB_URL: ORIGIN,
    APP_DATABASE_URL: appUrl,
    REDIS_URL: 'redis://localhost:6379',
    ...(hubspotBaseUrl
      ? {
          HUBSPOT_CLIENT_ID: FAKE_CLIENT_ID,
          HUBSPOT_CLIENT_SECRET: FAKE_CLIENT_SECRET,
          HUBSPOT_API_BASE_URL: hubspotBaseUrl,
          TOKEN_ENCRYPTION_KEYS: TEST_ENCRYPTION_KEY,
        }
      : {}),
  });
  const deps: AppDeps = {
    db,
    env,
    email,
    logger: pino({ level: 'silent' }),
    authRateLimit,
    ...(syncQueue ? { syncQueue } : {}),
    ...(webhookQueue ? { webhookQueue } : {}),
    ...extras,
  };
  const app = createApp(deps);
  return {
    app,
    db,
    owner,
    email,
    // createApp resolves HubSpot services from the environment; mirror that for direct calls.
    deps: { ...deps, hubspot: createHubSpotServices(env, db) },
    close: async () => {
      await Promise.all([db.$disconnect(), owner.$disconnect()]);
    },
  };
}

/** A supertest agent that keeps cookies and sends the headers a real browser client sends. */
export function browser(app: Express) {
  const agent = request.agent(app);
  return {
    agent,
    get: (path: string) => agent.get(`/api/v1${path}`),
    post: (path: string, body?: object) =>
      agent
        .post(`/api/v1${path}`)
        .set('Origin', ORIGIN)
        .set('x-heyagent-csrf', '1')
        .send(body ?? {}),
    patch: (path: string, body?: object) =>
      agent
        .patch(`/api/v1${path}`)
        .set('Origin', ORIGIN)
        .set('x-heyagent-csrf', '1')
        .send(body ?? {}),
  };
}

export const uniqueEmail = (prefix = 'user') => `${prefix}-${randomUUID().slice(0, 8)}@example.com`;

/** Registers a company through the API and verifies the email, like a real sign-up. */
export async function registerCompany(ctx: TestContext, company = 'Acme Field Sales') {
  const email = uniqueEmail('admin');
  const client = browser(ctx.app);
  const res = await client.post('/auth/register', {
    companyName: company,
    name: 'Ada Admin',
    email,
    password: PASSWORD,
  });
  if (res.status !== 202)
    throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  await client.post('/auth/verify-email', { token: ctx.email.tokenFor(email) });
  const user = await ctx.owner.user.findUniqueOrThrow({ where: { email } });
  const member = await ctx.owner.tenantMember.findFirstOrThrow({ where: { userId: user.id } });
  return { email, userId: user.id, tenantId: member.tenantId, memberId: member.id };
}

/** Signs in and returns a client holding the session cookie. */
export async function signIn(ctx: TestContext, email: string, password = PASSWORD) {
  const client = browser(ctx.app);
  const res = await client.post('/auth/login', { email, password });
  if (res.status !== 200)
    throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
  return client;
}

/** Seeds a verified field agent in `tenantId` directly (the invitation flow arrives in Phase 4). */
export async function seedFieldAgent(ctx: TestContext, tenantId: string) {
  const email = uniqueEmail('agent');
  const user = await ctx.owner.user.create({
    data: {
      email,
      name: 'Fay Agent',
      passwordHash: await hashPassword(PASSWORD),
      emailVerifiedAt: new Date(),
    },
  });
  const member = await ctx.owner.tenantMember.create({
    data: { tenantId, userId: user.id, role: 'FIELD_AGENT' },
  });
  return { email, userId: user.id, memberId: member.id };
}

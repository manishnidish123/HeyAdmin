import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createBullQueue,
  createBullWebhookQueue,
  createWebhookWorker,
  createSyncWorker,
  HubSpotContacts,
  MemoryRateLimiter,
  RedisRateLimiter,
  type SyncDeps,
  type SyncQueue,
} from '@hey-agent/sync';
import { FakeHubSpot } from './fake-hubspot';
import { createTestContext, registerCompany, signIn, type TestContext } from './helpers';

/** The same pipeline as production: API -> BullMQ (real Redis) -> worker -> fake HubSpot. */
const fake = new FakeHubSpot();
let ctx: TestContext;
let redis: Redis;
let queue: SyncQueue;
const queueName = `test-hubspot-sync-${randomUUID().slice(0, 8)}`;

beforeAll(async () => {
  await fake.start();
  redis = new Redis('redis://localhost:6379', { maxRetriesPerRequest: null });
  queue = createBullQueue(redis, queueName);
  ctx = createTestContext(undefined, fake.baseUrl, queue);
});
afterAll(async () => {
  await queue.close();
  await redis.quit();
  await ctx.close();
  await fake.stop();
});

async function waitFor<T>(fn: () => Promise<T | undefined | false>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('timed out waiting for condition');
}

function deps(overrides: Partial<SyncDeps> = {}): SyncDeps {
  return {
    db: ctx.db,
    tokens: ctx.deps.hubspot!.tokens,
    api: new HubSpotContacts({ baseUrl: fake.baseUrl }),
    limiter: new MemoryRateLimiter(1000),
    logger: { info() {}, warn() {}, error() {} },
    backoffMs: () => 300,
    readyPortals: new Set(),
    ...overrides,
  };
}

async function connectedCompany(name: string) {
  const reg = await registerCompany(ctx, name);
  const client = await signIn(ctx, reg.email);
  const start = await client.post(`/t/${reg.tenantId}/hubspot/connect`);
  const state = new URL(start.body.url).searchParams.get('state')!;
  const portal = 8_000_000 + Math.floor(Math.random() * 900_000);
  await client.agent
    .get('/api/v1/hubspot/oauth/callback')
    .query({ code: fake.issueCode(portal), state })
    .redirects(0);
  return { ...reg, client, portal };
}

describe('BullMQ worker', () => {
  it('processes a lead end to end, and retries a temporary failure through a delayed job', async () => {
    const c = await connectedCompany('Queue E2E');
    const worker = createSyncWorker(redis, deps(), queue, { queueName });
    try {
      fake.failContacts(503); // first attempt fails, the delayed retry succeeds
      const res = await c.client.post(`/t/${c.tenantId}/leads`, {
        firstName: 'Bull',
        lastName: 'MQ',
      });
      expect(res.status).toBe(201);
      await waitFor(async () => {
        const lead = await ctx.owner.lead.findUnique({ where: { id: res.body.id } });
        return lead?.syncStatus === 'SYNCED';
      });
      const job = await ctx.owner.syncJob.findFirstOrThrow({ where: { leadId: res.body.id } });
      expect(job).toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
      expect(fake.contactsOf(c.portal).size).toBe(1);
    } finally {
      await worker.close();
    }
  });

  it('enqueueing the same job twice runs it once', async () => {
    const c = await connectedCompany('Queue Twice');
    const res = await c.client.post(`/t/${c.tenantId}/leads`, {
      firstName: 'Twice',
      lastName: 'Once',
    });
    const job = await ctx.owner.syncJob.findFirstOrThrow({ where: { leadId: res.body.id } });
    await queue.enqueue({ tenantId: c.tenantId, jobId: job.id });
    await queue.enqueue({ tenantId: c.tenantId, jobId: job.id });
    const worker = createSyncWorker(redis, deps(), queue, { queueName });
    try {
      await waitFor(
        async () =>
          (await ctx.owner.syncJob.findUnique({ where: { id: job.id } }))?.status === 'SUCCEEDED',
      );
      expect(fake.contactsOf(c.portal).size).toBe(1);
      expect((await ctx.owner.syncLog.findMany({ where: { syncJobId: job.id } })).length).toBe(1);
    } finally {
      await worker.close();
    }
  });
});

describe('Redis rate limiter', () => {
  it('shares one budget per portal across callers and keeps portals apart', async () => {
    const limiter = new RedisRateLimiter(redis, 5);
    const portal = BigInt(9_000_000 + Math.floor(Math.random() * 900_000));
    const other = portal + 1n;
    const results = await Promise.all(Array.from({ length: 8 }, () => limiter.acquire(portal)));
    expect(results.filter((r) => r === 0)).toHaveLength(5);
    expect(Math.max(...results)).toBeGreaterThan(0);
    expect(Math.max(...results)).toBeLessThanOrEqual(10_000);
    expect(await limiter.acquire(other)).toBe(0);
  });
});

describe('BullMQ webhook queue', () => {
  it('delivers a queued batch to the worker, and a repeated delivery is applied once', async () => {
    const c = await connectedCompany('Queue Webhook');
    const lead = await ctx.owner.lead.create({
      data: {
        tenantId: c.tenantId,
        createdById: c.memberId,
        firstName: 'Hook',
        lastName: 'Queue',
        hubspotContactId: '31337',
        syncStatus: 'SYNCED',
      },
    });
    const name = `test-hubspot-webhooks-${randomUUID().slice(0, 8)}`;
    const wq = createBullWebhookQueue(redis, name);
    const worker = createWebhookWorker(
      redis,
      { db: ctx.db, logger: { info() {}, warn() {}, error() {} } },
      { queueName: name },
    );
    try {
      const events = [
        { eventId: 1, portalId: c.portal, subscriptionType: 'contact.deletion', objectId: 31337 },
      ];
      await wq.enqueue(events);
      await wq.enqueue(events); // HubSpot retry of the same batch
      await waitFor(async () => {
        const row = await ctx.owner.lead.findUnique({ where: { id: lead.id } });
        return row?.hubspotContactId === null;
      });
      expect(
        await ctx.owner.auditLog.count({
          where: { tenantId: c.tenantId, action: 'hubspot.contact_deleted' },
        }),
      ).toBe(1);
    } finally {
      await worker.close();
      await wq.close();
    }
  });
});

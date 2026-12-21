import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computeSignatureV3, type TokenManager } from '@hey-agent/hubspot-client';
import {
  processWebhookEvents,
  reconcileInstallations,
  type WebhookEvent,
  type WebhookQueue,
} from '@hey-agent/sync';
import { FakeHubSpot, FAKE_CLIENT_SECRET } from './fake-hubspot';
import { createTestContext, registerCompany, signIn, type TestContext } from './helpers';

class MemoryWebhookQueue implements WebhookQueue {
  batches: WebhookEvent[][] = [];
  fail = false;
  async enqueue(events: WebhookEvent[]) {
    if (this.fail) throw new Error('redis down');
    this.batches.push(events);
  }
  async close() {}
  take() {
    return this.batches.splice(0).flat();
  }
}

const fake = new FakeHubSpot();
const queue = new MemoryWebhookQueue();
let ctx: TestContext;
let portalSeq = 6_100_000 + Math.floor(Math.random() * 400_000);
const nextPortal = () => ++portalSeq;
const silent = { info() {}, warn() {}, error() {} };
const URL_PATH = '/api/v1/hubspot/webhooks';

beforeAll(async () => {
  await fake.start();
  ctx = createTestContext(undefined, fake.baseUrl, undefined, queue);
});
afterAll(async () => {
  await ctx.close();
  await fake.stop();
});

type Company = Awaited<ReturnType<typeof company>>;
async function company(name: string) {
  const reg = await registerCompany(ctx, name);
  return { ...reg, client: await signIn(ctx, reg.email) };
}
async function connect(c: Company, portal = nextPortal()) {
  const start = await c.client.post(`/t/${c.tenantId}/hubspot/connect`);
  const state = new URL(start.body.url).searchParams.get('state')!;
  await c.client.agent
    .get('/api/v1/hubspot/oauth/callback')
    .query({ code: fake.issueCode(portal), state })
    .redirects(0);
  return portal;
}
async function linkedLead(c: Company, contactId: string) {
  return ctx.owner.lead.create({
    data: {
      tenantId: c.tenantId,
      createdById: c.memberId,
      firstName: 'Wendy',
      lastName: `Hook-${randomUUID().slice(0, 4)}`,
      hubspotContactId: contactId,
      syncStatus: 'SYNCED',
      lastSyncedAt: new Date(),
    },
  });
}
const leadRow = (id: string) => ctx.owner.lead.findUniqueOrThrow({ where: { id } });

/** A delivery as HubSpot sends it: JSON array, v3 signature over the raw bytes. */
function deliver(
  events: unknown[],
  opts: { secret?: string; timestamp?: number; sign?: 'v3' | 'v1' | 'none' } = {},
) {
  const body = JSON.stringify(events);
  const timestamp = String(opts.timestamp ?? Date.now());
  const r = request(ctx.app).post(URL_PATH).set('content-type', 'application/json');
  if (opts.sign === 'v1')
    r.set(
      'X-HubSpot-Signature',
      createHash('sha256')
        .update(`${opts.secret ?? FAKE_CLIENT_SECRET}${body}`)
        .digest('hex'),
    );
  else if (opts.sign !== 'none')
    r.set('X-HubSpot-Request-Timestamp', timestamp).set(
      'X-HubSpot-Signature-v3',
      computeSignatureV3({
        secret: opts.secret ?? FAKE_CLIENT_SECRET,
        method: 'POST',
        uri: `https://api.test.example${URL_PATH}`,
        rawBody: body,
        timestamp,
      }),
    );
  return r.send(body);
}
const deletion = (
  portalId: number,
  objectId: number,
  eventId = Math.floor(Math.random() * 1e9),
) => ({
  eventId,
  portalId,
  subscriptionType: 'contact.deletion',
  objectId,
  occurredAt: Date.now(),
  propertyValue: 'must-not-be-kept@example.com',
});

describe('webhook endpoint', () => {
  it('accepts a signed batch, keeps only the fields it needs, and queues it', async () => {
    queue.take();
    const res = await deliver([
      deletion(1, 10),
      { ...deletion(2, 11), subscriptionType: undefined, eventType: 'contact.deletion' },
    ]);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ accepted: 2 });
    const events = queue.take();
    expect(events.map((e) => e.subscriptionType)).toEqual(['contact.deletion', 'contact.deletion']);
    expect(JSON.stringify(events)).not.toContain('must-not-be-kept');
  });

  it('accepts the legacy v1 signature when no v3 header is present', async () => {
    queue.take();
    expect((await deliver([deletion(1, 10)], { sign: 'v1' })).status).toBe(200);
    expect(queue.take()).toHaveLength(1);
  });

  it('rejects unsigned, wrongly signed, stale and tampered deliveries without queueing', async () => {
    queue.take();
    expect((await deliver([deletion(1, 10)], { sign: 'none' })).status).toBe(401);
    expect((await deliver([deletion(1, 10)], { secret: 'wrong' })).status).toBe(401);
    expect((await deliver([deletion(1, 10)], { sign: 'v1', secret: 'wrong' })).status).toBe(401);
    expect((await deliver([deletion(1, 10)], { timestamp: Date.now() - 6 * 60_000 })).status).toBe(
      401,
    );
    // Body changed after signing (e.g. a different portal).
    const body = JSON.stringify([deletion(1, 10)]);
    const timestamp = String(Date.now());
    const sig = computeSignatureV3({
      secret: FAKE_CLIENT_SECRET,
      method: 'POST',
      uri: `https://api.test.example${URL_PATH}`,
      rawBody: body,
      timestamp,
    });
    const forged = await request(ctx.app)
      .post(URL_PATH)
      .set('content-type', 'application/json')
      .set('X-HubSpot-Request-Timestamp', timestamp)
      .set('X-HubSpot-Signature-v3', sig)
      .send(body.replace('"portalId":1', '"portalId":2'));
    expect(forged.status).toBe(401);
    expect(queue.take()).toEqual([]);
  });

  it('rejects non-array bodies and skips malformed events instead of failing the batch', async () => {
    queue.take();
    const notArray = await request(ctx.app)
      .post(URL_PATH)
      .set('content-type', 'application/json')
      .set(
        'X-HubSpot-Signature',
        createHash('sha256').update(`${FAKE_CLIENT_SECRET}{}`).digest('hex'),
      )
      .send('{}');
    expect(notArray.status).toBe(400);
    const res = await deliver([deletion(1, 10), { portalId: 'abc' }, { nope: true }, 5]);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ accepted: 1 });
    expect(queue.take()).toHaveLength(1);
  });

  it('answers 503 (so HubSpot retries) when events cannot be queued', async () => {
    queue.fail = true;
    try {
      const res = await deliver([deletion(1, 10)]);
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('QUEUE_UNAVAILABLE');
    } finally {
      queue.fail = false;
    }
    const noQueue = createTestContext(undefined, fake.baseUrl);
    try {
      const body = '[{"portalId":1,"subscriptionType":"contact.deletion","objectId":1}]';
      const res = await request(noQueue.app)
        .post(URL_PATH)
        .set('content-type', 'application/json')
        .set(
          'X-HubSpot-Signature',
          createHash('sha256').update(`${FAKE_CLIENT_SECRET}${body}`).digest('hex'),
        )
        .send(body);
      expect(res.status).toBe(503);
    } finally {
      await noQueue.close();
    }
  });

  it('is not authenticated by a Hey! Agent session', async () => {
    const c = await company('Hook Cookie');
    const res = await c.client.agent.post(URL_PATH).send([deletion(1, 10)]);
    expect(res.status).toBe(401);
  });
});

describe('processing events', () => {
  it('unlinks a lead whose contact was deleted in HubSpot, idempotently', async () => {
    const c = await company('Hook Delete');
    const portal = await connect(c);
    const lead = await linkedLead(c, '4001');
    const other = await linkedLead(c, '4002');
    const events: WebhookEvent[] = [
      { portalId: portal, subscriptionType: 'contact.deletion', objectId: 4001 },
    ];
    expect(await processWebhookEvents({ db: ctx.db, logger: silent }, events)).toEqual({
      handled: 1,
      ignored: 0,
      unknownPortal: 0,
    });
    expect(await leadRow(lead.id)).toMatchObject({
      hubspotContactId: null,
      syncStatus: 'NOT_SYNCED',
      lastSyncedAt: null,
    });
    expect((await leadRow(other.id)).hubspotContactId).toBe('4002');
    await processWebhookEvents({ db: ctx.db, logger: silent }, events); // again: no change, no second audit
    expect(
      await ctx.owner.auditLog.count({
        where: { tenantId: c.tenantId, action: 'hubspot.contact_deleted' },
      }),
    ).toBe(1);
    // The lead and its data are untouched apart from the link.
    expect((await leadRow(lead.id)).deletedAt).toBeNull();
  });

  it('repoints leads when HubSpot merges contacts', async () => {
    const c = await company('Hook Merge');
    const portal = await connect(c);
    const a = await linkedLead(c, '5001');
    const b = await linkedLead(c, '5002');
    const bystander = await linkedLead(c, '5003');
    await processWebhookEvents({ db: ctx.db, logger: silent }, [
      {
        portalId: portal,
        subscriptionType: 'contact.merge',
        primaryObjectId: 5003,
        mergedObjectIds: [5001, 5002],
      },
    ]);
    expect((await leadRow(a.id)).hubspotContactId).toBe('5003');
    expect((await leadRow(b.id)).hubspotContactId).toBe('5003');
    expect((await leadRow(bystander.id)).hubspotContactId).toBe('5003');
    expect(
      await ctx.owner.auditLog.count({
        where: { tenantId: c.tenantId, action: 'hubspot.contact_merged' },
      }),
    ).toBe(1);
  });

  it('ignores other event types and unknown or disconnected accounts', async () => {
    const c = await company('Hook Ignore');
    const portal = await connect(c);
    const lead = await linkedLead(c, '6001');
    const res = await processWebhookEvents({ db: ctx.db, logger: silent }, [
      { portalId: portal, subscriptionType: 'contact.creation', objectId: 6001 },
      { portalId: portal, subscriptionType: 'contact.propertyChange', objectId: 6001 },
      { portalId: 987654321, subscriptionType: 'contact.deletion', objectId: 6001 },
    ]);
    expect(res).toEqual({ handled: 0, ignored: 2, unknownPortal: 1 });
    expect((await leadRow(lead.id)).hubspotContactId).toBe('6001');
    await c.client.post(`/t/${c.tenantId}/hubspot/disconnect`);
    const after = await processWebhookEvents({ db: ctx.db, logger: silent }, [
      { portalId: portal, subscriptionType: 'contact.deletion', objectId: 6001 },
    ]);
    expect(after.unknownPortal).toBe(1);
    expect((await leadRow(lead.id)).hubspotContactId).toBe('6001');
  });

  it('keeps two companies apart even when contact IDs collide (critical)', async () => {
    const a = await company('Hook Iso A');
    const b = await company('Hook Iso B');
    const pa = await connect(a);
    const pb = await connect(b);
    const leadA = await linkedLead(a, '7001');
    const leadB = await linkedLead(b, '7001'); // same contact ID, different HubSpot account
    await processWebhookEvents({ db: ctx.db, logger: silent }, [
      { portalId: pa, subscriptionType: 'contact.deletion', objectId: 7001 },
    ]);
    expect((await leadRow(leadA.id)).hubspotContactId).toBeNull();
    expect((await leadRow(leadB.id)).hubspotContactId).toBe('7001');
    await processWebhookEvents({ db: ctx.db, logger: silent }, [
      {
        portalId: pb,
        subscriptionType: 'contact.merge',
        primaryObjectId: 7009,
        mergedObjectIds: [7001],
      },
    ]);
    expect((await leadRow(leadB.id)).hubspotContactId).toBe('7009');
    expect((await leadRow(leadA.id)).hubspotContactId).toBeNull();
  });

  it('end to end: a signed delivery, queued, then applied', async () => {
    const c = await company('Hook E2E');
    const portal = await connect(c);
    const lead = await linkedLead(c, '8001');
    queue.take();
    expect((await deliver([deletion(portal, 8001)])).status).toBe(200);
    await processWebhookEvents({ db: ctx.db, logger: silent }, queue.take());
    expect((await leadRow(lead.id)).hubspotContactId).toBeNull();
  });
});

describe('daily installation check (uninstall detection)', () => {
  const deps = () => ({
    db: ctx.db,
    tokens: ctx.deps.hubspot!.tokens as TokenManager,
    logger: silent,
  });

  it('marks only the revoked connection, stops its waiting jobs, and leaves others alone', async () => {
    const gone = await company('Check Gone');
    const kept = await company('Check Kept');
    const pGone = await connect(gone);
    const pKept = await connect(kept);
    const leadGone = await linkedLead(gone, '9001');
    await ctx.owner.lead.update({ where: { id: leadGone.id }, data: { syncStatus: 'PENDING' } });
    const job = await ctx.owner.syncJob.create({
      data: { tenantId: gone.tenantId, leadId: leadGone.id, idempotencyKey: 'k' },
    });

    fake.revoke(pGone); // customer uninstalled the app in HubSpot
    const before = fake.refreshCalls;
    const res = await reconcileInstallations(deps());
    // The shared test database may hold installations from other test files; only ours matter.
    expect(res.revoked).toBeGreaterThanOrEqual(1);
    expect(fake.refreshCalls - before).toBeGreaterThanOrEqual(2); // every active connection was checked

    const inst = (id: string) =>
      ctx.owner.hubSpotInstallation.findFirstOrThrow({ where: { tenantId: id } });
    expect((await inst(gone.tenantId)).status).toBe('REVOKED');
    expect(await ctx.owner.oAuthCredential.count({ where: { tenantId: gone.tenantId } })).toBe(0);
    expect((await ctx.owner.syncJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe(
      'CANCELLED',
    );
    expect((await leadRow(leadGone.id)).syncStatus).toBe('NOT_SYNCED');
    expect(
      await ctx.owner.auditLog.count({
        where: { tenantId: gone.tenantId, action: 'hubspot.revoked' },
      }),
    ).toBe(1);

    expect((await inst(kept.tenantId)).status).toBe('ACTIVE');
    expect(fake.currentAccessToken(pKept)).toBeTruthy();
    // The company sees that it must reconnect, and can.
    expect((await gone.client.get(`/t/${gone.tenantId}/hubspot`)).body).toMatchObject({
      connected: false,
      installation: { status: 'REVOKED' },
    });
    await connect(gone);
    expect((await gone.client.get(`/t/${gone.tenantId}/hubspot`)).body.connected).toBe(true);
  });

  it('does not revoke anything when HubSpot is merely unreachable', async () => {
    const c = await company('Check Outage');
    await connect(c);
    fake.failNext('refresh', 503);
    const res = await reconcileInstallations(deps());
    expect(res.errors).toBeGreaterThanOrEqual(1);
    expect(
      (await ctx.owner.hubSpotInstallation.findFirstOrThrow({ where: { tenantId: c.tenantId } }))
        .status,
    ).toBe('ACTIVE');
  });

  it('does not let the app role list other companies installations directly', async () => {
    expect(await ctx.db.hubSpotInstallation.count()).toBe(0);
  });
});

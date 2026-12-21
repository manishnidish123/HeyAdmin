import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashToken } from '@hey-agent/auth';
import { ConnectionRevokedError } from '@hey-agent/hubspot-client';
import {
  HubSpotContacts,
  listStaleJobs,
  MemoryRateLimiter,
  processSyncJob,
  type SyncDeps,
  type SyncJobData,
  type SyncQueue,
} from '@hey-agent/sync';
import { FakeHubSpot } from './fake-hubspot';
import {
  createTestContext,
  registerCompany,
  seedFieldAgent,
  signIn,
  type TestContext,
} from './helpers';

/** In-memory stand-in for BullMQ: records what the API enqueued. */
class MemoryQueue implements SyncQueue {
  jobs: SyncJobData[] = [];
  async enqueue(data: SyncJobData) {
    if (!this.jobs.some((j) => j.jobId === data.jobId)) this.jobs.push(data);
  }
  async close() {}
  take(): SyncJobData[] {
    return this.jobs.splice(0);
  }
}

const fake = new FakeHubSpot();
const queue = new MemoryQueue();
let ctx: TestContext;
let portalSeq = 7_000_000 + Math.floor(Math.random() * 1_000_000);
const nextPortal = () => ++portalSeq;
const HS = (tenantId: string) => `/t/${tenantId}/hubspot`;

beforeAll(async () => {
  await fake.start();
  ctx = createTestContext(undefined, fake.baseUrl, queue);
});
afterAll(async () => {
  await ctx.close();
  await fake.stop();
});

type Client = Awaited<ReturnType<typeof signIn>>;
async function company(name: string) {
  const reg = await registerCompany(ctx, name);
  return { ...reg, client: await signIn(ctx, reg.email) };
}
type Company = Awaited<ReturnType<typeof company>>;

async function connect(c: Company, portal = nextPortal()) {
  const start = await c.client.post(`${HS(c.tenantId)}/connect`);
  const state = new URL(start.body.url).searchParams.get('state')!;
  await c.client.agent
    .get('/api/v1/hubspot/oauth/callback')
    .query({ code: fake.issueCode(portal), state })
    .redirects(0);
  return portal;
}

const emailSeq = { n: 0 };
async function newLead(c: Company, extra: Record<string, unknown> = {}, client: Client = c.client) {
  const n = ++emailSeq.n;
  const res = await client.post(`/t/${c.tenantId}/leads`, {
    firstName: `Lee${n}`,
    lastName: 'Lead',
    email: `lee${n}-${randomUUID().slice(0, 6)}@example.com`,
    phone: `(555) 01${String(n).padStart(2, '0')} 0000`,
    companyName: 'Acme',
    ...extra,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; email: string };
}

function syncDeps(overrides: Partial<SyncDeps> = {}): SyncDeps {
  return {
    db: ctx.db,
    tokens: ctx.deps.hubspot!.tokens,
    api: new HubSpotContacts({ baseUrl: fake.baseUrl }),
    limiter: new MemoryRateLimiter(1000),
    logger: { info() {}, warn() {}, error() {} },
    maxAttempts: 4,
    backoffMs: (attempt) => attempt * 1000,
    readyPortals: new Set(),
    ...overrides,
  };
}

/** Runs every queued job once, like a worker would. */
async function drain(deps = syncDeps()) {
  const outcomes = [];
  for (const j of queue.take()) outcomes.push(await processSyncJob(deps, j));
  return outcomes;
}
const jobFor = (leadId: string) =>
  ctx.owner.syncJob.findFirstOrThrow({ where: { leadId }, orderBy: { createdAt: 'desc' } });
const leadRow = (id: string) => ctx.owner.lead.findUniqueOrThrow({ where: { id } });
const contactOf = (portal: number, hubspotContactId: string | null) =>
  fake.contactsOf(portal).get(hubspotContactId ?? '');

describe('queueing a sync when a lead changes', () => {
  it('saves a job with the lead, marks it pending, and enqueues it', async () => {
    const c = await company('Sync Queue');
    await connect(c);
    queue.take();
    const lead = await newLead(c);
    const job = await jobFor(lead.id);
    expect(job).toMatchObject({ status: 'QUEUED', attempts: 0, tenantId: c.tenantId });
    expect((await leadRow(lead.id)).syncStatus).toBe('PENDING');
    expect(queue.jobs).toEqual([{ tenantId: c.tenantId, jobId: job.id }]);
  });

  it('does nothing when HubSpot is not connected', async () => {
    const c = await company('Sync Unconnected');
    queue.take();
    const lead = await newLead(c);
    expect(await ctx.owner.syncJob.count({ where: { leadId: lead.id } })).toBe(0);
    expect((await leadRow(lead.id)).syncStatus).toBe('NOT_SYNCED');
    expect(queue.jobs).toEqual([]);
  });

  it('coalesces edits made while a job is waiting', async () => {
    const c = await company('Sync Coalesce');
    await connect(c);
    const lead = await newLead(c);
    for (const city of ['Austin', 'Dallas', 'Houston'])
      await c.client.patch(`/t/${c.tenantId}/leads/${lead.id}`, { city });
    expect(await ctx.owner.syncJob.count({ where: { leadId: lead.id } })).toBe(1);
    await drain();
    const row = await leadRow(lead.id);
    expect(contactOf(Number((await portalOf(c))!), row.hubspotContactId)?.city).toBe('Houston');
  });

  it('keeps the lead saved even if the queue is unavailable', async () => {
    const down: SyncQueue = {
      enqueue: async () => {
        throw new Error('redis down');
      },
      close: async () => {},
    };
    const local = createTestContext(undefined, fake.baseUrl, down);
    try {
      const reg = await registerCompany(local, 'Sync QueueDown');
      const client = await signIn(local, reg.email);
      const start = await client.post(`${HS(reg.tenantId)}/connect`);
      const state = new URL(start.body.url).searchParams.get('state')!;
      await client.agent
        .get('/api/v1/hubspot/oauth/callback')
        .query({ code: fake.issueCode(nextPortal()), state })
        .redirects(0);
      const res = await client.post(`/t/${reg.tenantId}/leads`, {
        firstName: 'Q',
        lastName: 'Down',
      });
      expect(res.status).toBe(201);
      const job = await local.owner.syncJob.findFirstOrThrow({ where: { leadId: res.body.id } });
      expect(job.status).toBe('QUEUED'); // waiting for the sweeper
    } finally {
      await local.close();
    }
  });
});

async function portalOf(c: Company) {
  const inst = await ctx.owner.hubSpotInstallation.findFirst({
    where: { tenantId: c.tenantId, status: 'ACTIVE' },
  });
  return inst?.portalId;
}

describe('syncing a lead to HubSpot', () => {
  it('creates the properties and the contact, and records the result', async () => {
    const c = await company('Sync Happy');
    const portal = await connect(c);
    const lead = await newLead(c, { source: 'Trade show', status: 'CONTACTED', city: 'Austin' });
    const [outcome] = await drain();
    expect(outcome).toEqual({ kind: 'done' });

    for (const p of [
      'hey_agent_lead_id',
      'hey_agent_lead_status',
      'hey_agent_lead_source',
      'hey_agent_assigned_agent',
      'hey_agent_territory',
    ])
      expect(fake.propertiesOf(portal).has(p)).toBe(true);

    const row = await leadRow(lead.id);
    expect(row).toMatchObject({ syncStatus: 'SYNCED' });
    expect(row.lastSyncedAt).not.toBeNull();
    const contact = contactOf(portal, row.hubspotContactId)!;
    expect(contact).toMatchObject({
      firstname: expect.stringContaining('Lee'),
      lastname: 'Lead',
      email: lead.email,
      company: 'Acme',
      city: 'Austin',
      hey_agent_lead_id: lead.id,
      hey_agent_lead_status: 'Contacted',
      hey_agent_lead_source: 'Trade show',
    });
    const job = await jobFor(lead.id);
    expect(job).toMatchObject({ status: 'SUCCEEDED', attempts: 1 });
    const logs = await ctx.owner.syncLog.findMany({ where: { syncJobId: job.id } });
    expect(logs).toHaveLength(1);
    expect(logs[0]!.error).toBeNull();
  });

  it('is idempotent: re-running a finished job, or a lost result, never duplicates the contact', async () => {
    const c = await company('Sync Idempotent');
    const portal = await connect(c);
    const lead = await newLead(c);
    const [data] = queue.jobs.slice(-1);
    await drain();
    expect(await processSyncJob(syncDeps(), data!)).toMatchObject({ kind: 'skipped' });
    const first = (await leadRow(lead.id)).hubspotContactId!;

    // Simulate a crash after HubSpot accepted the contact but before we saved its ID.
    await ctx.owner.lead.update({ where: { id: lead.id }, data: { hubspotContactId: null } });
    await c.client.post(`${HS(c.tenantId)}/sync/leads/${lead.id}`);
    await drain();
    expect((await leadRow(lead.id)).hubspotContactId).toBe(first);
    expect(
      [...fake.contactsOf(portal).values()].filter((x) => x.hey_agent_lead_id === lead.id),
    ).toHaveLength(1);
  });

  it('respects the overwrite policy and never sends blanks', async () => {
    const c = await company('Sync Policy');
    const portal = await connect(c);
    const lead = await newLead(c, { city: 'Austin', status: 'NEW' });
    await drain();
    const id = (await leadRow(lead.id)).hubspotContactId!;

    // A sales rep edits the contact in HubSpot.
    fake.setContactProperty(portal, id, 'firstname', 'Edited in HubSpot');
    fake.setContactProperty(portal, id, 'city', 'Edited City');

    // Hey! Agent: change name (IF_EMPTY: kept), status (ALWAYS: sent), and blank out the phone.
    await c.client.patch(`/t/${c.tenantId}/leads/${lead.id}`, {
      firstName: 'Renamed',
      status: 'QUALIFIED',
      phone: null,
    });
    await drain();
    const contact = contactOf(portal, id)!;
    expect(contact.firstname).toBe('Edited in HubSpot');
    expect(contact.hey_agent_lead_status).toBe('Qualified');
    expect(contact.phone).toBeTruthy(); // not wiped by the blank

    // Switch first name to ALWAYS and city to NEVER.
    const current = (await c.client.get(`${HS(c.tenantId)}/mappings`)).body.mappings as {
      localField: string;
      hubspotProperty: string;
      overwritePolicy: string;
      enabled: boolean;
    }[];
    const next = current.map((m) =>
      m.localField === 'firstName'
        ? { ...m, overwritePolicy: 'ALWAYS' }
        : m.localField === 'city'
          ? { ...m, overwritePolicy: 'NEVER' }
          : m,
    );
    expect(
      (
        await c.client.agent
          .put(`/api/v1${HS(c.tenantId)}/mappings`)
          .set('Origin', 'http://localhost:5173')
          .set('x-heyagent-csrf', '1')
          .send({ mappings: next })
      ).status,
    ).toBe(200);
    await c.client.patch(`/t/${c.tenantId}/leads/${lead.id}`, { city: 'Dallas' });
    await drain();
    const after = contactOf(portal, id)!;
    expect(after.firstname).toBe('Renamed');
    expect(after.city).toBe('Edited City');
  });

  it('recreates a contact that was deleted in HubSpot', async () => {
    const c = await company('Sync Recreate');
    const portal = await connect(c);
    const lead = await newLead(c);
    await drain();
    const before = (await leadRow(lead.id)).hubspotContactId!;
    fake.deleteContact(portal, before);
    await c.client.patch(`/t/${c.tenantId}/leads/${lead.id}`, { city: 'Reno' });
    await drain();
    const after = (await leadRow(lead.id)).hubspotContactId!;
    expect(after).not.toBe(before);
    expect(contactOf(portal, after)?.city).toBe('Reno');
  });

  it('skips a lead that was deleted before the job ran', async () => {
    const c = await company('Sync Deleted');
    await connect(c);
    const lead = await newLead(c);
    await c.client.agent
      .delete(`/api/v1/t/${c.tenantId}/leads/${lead.id}`)
      .set('Origin', 'http://localhost:5173')
      .set('x-heyagent-csrf', '1');
    const [outcome] = await drain();
    expect(outcome).toMatchObject({ kind: 'skipped', reason: 'lead_deleted' });
    expect((await jobFor(lead.id)).status).toBe('CANCELLED');
  });

  it('queues a follow-up when the lead changes while it is being sent', async () => {
    const c = await company('Sync Race');
    const portal = await connect(c);
    const lead = await newLead(c);
    const real = new HubSpotContacts({ baseUrl: fake.baseUrl });
    const racing = Object.create(real) as HubSpotContacts;
    racing.upsert = async (...args) => {
      await ctx.owner.lead.update({ where: { id: lead.id }, data: { city: 'Mid-flight' } });
      return real.upsert(...args);
    };
    const [outcome] = await drain(syncDeps({ api: racing }));
    expect(outcome).toMatchObject({ kind: 'done', followUpJobId: expect.any(String) });
    expect((await leadRow(lead.id)).syncStatus).toBe('PENDING');
    // The follow-up carries the new value.
    await processSyncJob(syncDeps(), {
      tenantId: c.tenantId,
      jobId: (outcome as { followUpJobId: string }).followUpJobId,
    });
    const row = await leadRow(lead.id);
    expect(row.syncStatus).toBe('SYNCED');
    expect(contactOf(portal, row.hubspotContactId)?.city).toBe('Mid-flight');
  });
});

describe('failures and retries', () => {
  it('retries a temporary HubSpot error with a delay, then succeeds', async () => {
    const c = await company('Sync Retry');
    const portal = await connect(c);
    const lead = await newLead(c);
    fake.failContacts(503);
    const [first] = await drain();
    expect(first).toMatchObject({ kind: 'retry', delayMs: 1000 });
    let job = await jobFor(lead.id);
    expect(job).toMatchObject({ status: 'QUEUED', attempts: 1, lastErrorCode: expect.any(String) });
    expect(job.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
    expect((await leadRow(lead.id)).syncStatus).toBe('PENDING');

    expect(await processSyncJob(syncDeps(), { tenantId: c.tenantId, jobId: job.id })).toEqual({
      kind: 'done',
    });
    job = await jobFor(lead.id);
    expect(job).toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
    const logs = await ctx.owner.syncLog.findMany({
      where: { syncJobId: job.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(logs.map((l) => l.httpStatus)).toEqual([503, 200]);
    expect(contactOf(portal, (await leadRow(lead.id)).hubspotContactId)).toBeDefined();
  });

  it('gives up after the maximum attempts, marks the lead failed, and can be retried by an admin', async () => {
    const c = await company('Sync GiveUp');
    await connect(c);
    const lead = await newLead(c);
    fake.failContacts(500, 3);
    const deps = syncDeps({ maxAttempts: 3 });
    const data = queue.take().at(-1)!;
    expect(await processSyncJob(deps, data)).toMatchObject({ kind: 'retry' });
    expect(await processSyncJob(deps, data)).toMatchObject({ kind: 'retry' });
    expect(await processSyncJob(deps, data)).toMatchObject({ kind: 'failed' });
    const job = await jobFor(lead.id);
    expect(job).toMatchObject({ status: 'FAILED', attempts: 3 });
    expect((await leadRow(lead.id)).syncStatus).toBe('FAILED');
    // A finished job never runs again by itself.
    expect(await processSyncJob(deps, data)).toMatchObject({ kind: 'skipped' });

    const overview = await c.client.get(`${HS(c.tenantId)}/sync`);
    expect(overview.body.summary).toMatchObject({ failed: 1 });
    expect(overview.body.jobs[0]).toMatchObject({ status: 'FAILED', lead: { id: lead.id } });
    expect(overview.body.jobs[0].error).toContain('gave up after 3 attempts');

    const retried = await c.client.post(`${HS(c.tenantId)}/sync/jobs/${job.id}/retry`);
    expect(retried.status).toBe(202);
    await drain();
    expect((await leadRow(lead.id)).syncStatus).toBe('SYNCED');
  });

  it('waits out HubSpot rate limits (Retry-After) without using up attempts', async () => {
    const c = await company('Sync Throttled');
    await connect(c);
    const lead = await newLead(c);
    fake.failContacts(429, 1, 7);
    const [outcome] = await drain();
    expect(outcome).toEqual({ kind: 'retry', delayMs: 7000 });
    const job = await jobFor(lead.id);
    expect(job).toMatchObject({ status: 'QUEUED', attempts: 0, lastErrorCode: 'RATE_LIMITED' });
  });

  it('fails permanently, without retrying, on errors that retrying cannot fix', async () => {
    const c = await company('Sync Permanent');
    await connect(c);
    // Map status to a property that does not exist in HubSpot.
    await putMapping(c, 'status', { hubspotProperty: 'no_such_property' });
    const lead = await newLead(c);
    const [outcome] = await drain();
    expect(outcome).toEqual({ kind: 'failed', code: 'VALIDATION_ERROR' });
    const job = await jobFor(lead.id);
    expect(job).toMatchObject({ status: 'FAILED', attempts: 1 });
    expect((await leadRow(lead.id)).syncStatus).toBe('FAILED');
    const log = await ctx.owner.syncLog.findFirstOrThrow({ where: { syncJobId: job.id } });
    expect(log.httpStatus).toBe(400);
    expect(log.correlationId).toMatch(/^corr-/);
    expect(log.error).toContain('no_such_property');
  });

  it('reports a contact that already exists in HubSpot as a conflict', async () => {
    const c = await company('Sync Conflict');
    const portal = await connect(c);
    const a = await newLead(c, { email: 'same@example.com' });
    await drain();
    expect(a.id).toBeTruthy();
    // A second lead with the same email (forced past duplicate detection).
    const res = await c.client.post(`/t/${c.tenantId}/leads?force=true`, {
      firstName: 'Dup',
      lastName: 'Email',
      email: 'same@example.com',
    });
    expect(res.status).toBe(201);
    const [outcome] = await drain();
    expect(outcome).toEqual({ kind: 'failed', code: 'CONTACT_CONFLICT' });
    expect(fake.contactsOf(portal).size).toBe(1);
  });

  it('refreshes the token once and retries when HubSpot rejects it with 401', async () => {
    const c = await company('Sync 401');
    const portal = await connect(c);
    const lead = await newLead(c);
    fake.expireAccessTokens(portal);
    const before = fake.refreshCalls;
    expect(await drain()).toEqual([{ kind: 'done' }]);
    expect(fake.refreshCalls - before).toBe(1);
    expect((await leadRow(lead.id)).syncStatus).toBe('SYNCED');
  });

  it('stops and marks the connection revoked when HubSpot has revoked access', async () => {
    const c = await company('Sync Revoked');
    const portal = await connect(c);
    const lead = await newLead(c);
    await ctx.owner.oAuthCredential.updateMany({
      where: { tenantId: c.tenantId },
      data: { accessExpiresAt: new Date(Date.now() - 1000) },
    });
    fake.revoke(portal);
    const [outcome] = await drain();
    expect(outcome).toEqual({ kind: 'failed', code: 'CONNECTION_REVOKED' });
    expect((await jobFor(lead.id)).status).toBe('FAILED');
    expect(
      (await ctx.owner.hubSpotInstallation.findFirstOrThrow({ where: { tenantId: c.tenantId } }))
        .status,
    ).toBe('REVOKED');
    expect(ConnectionRevokedError).toBeDefined();
  });

  it('fails cleanly if the company disconnected before the job ran', async () => {
    const c = await company('Sync Disconnected');
    await connect(c);
    const lead = await newLead(c);
    await c.client.post(`${HS(c.tenantId)}/disconnect`);
    const [outcome] = await drain();
    expect(outcome).toEqual({ kind: 'failed', code: 'NOT_CONNECTED' });
    expect((await jobFor(lead.id)).status).toBe('FAILED');
  });

  it('delays instead of sending when the portal is over its rate budget', async () => {
    const c = await company('Sync Budget');
    const other = await company('Sync Budget Other');
    await connect(c);
    await connect(other);
    // Budget of 3 requests per window: one job costs 3.
    const limiter = new MemoryRateLimiter(3);
    await newLead(c);
    await newLead(c);
    await newLead(other);
    const outcomes = await drain(syncDeps({ limiter }));
    expect(outcomes.filter((o) => o.kind === 'done')).toHaveLength(2); // one per portal
    const waiting = outcomes.find((o) => o.kind === 'retry');
    expect(waiting).toMatchObject({ kind: 'retry', delayMs: expect.any(Number) });
    expect((waiting as { delayMs: number }).delayMs).toBeGreaterThan(0);
    expect(
      await ctx.owner.syncJob.count({ where: { tenantId: c.tenantId, attempts: { gt: 0 } } }),
    ).toBe(1);
  });
});

async function putMapping(c: Company, field: string, change: Record<string, unknown>) {
  const current = (await c.client.get(`${HS(c.tenantId)}/mappings`)).body.mappings as Record<
    string,
    unknown
  >[];
  const next = current.map((m) => (m.localField === field ? { ...m, ...change } : m));
  const res = await c.client.agent
    .put(`/api/v1${HS(c.tenantId)}/mappings`)
    .set('Origin', 'http://localhost:5173')
    .set('x-heyagent-csrf', '1')
    .send({ mappings: next });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

describe('two HubSpot accounts: leads and credentials never cross (critical)', () => {
  it('delivers each company only to its own portal, even when processed concurrently', async () => {
    const a = await company('Portal Test A');
    const b = await company('Portal Test B');
    const pa = await connect(a);
    const pb = await connect(b);
    queue.take();

    // Same names and even the same email addresses in both companies.
    const leadsA: { id: string }[] = [];
    const leadsB: { id: string }[] = [];
    for (let i = 0; i < 4; i++) {
      leadsA.push(await newLead(a, { email: `shared${i}@example.com`, companyName: 'A Corp' }));
      leadsB.push(await newLead(b, { email: `shared${i}@example.com`, companyName: 'B Corp' }));
    }
    const jobs = queue.take();
    expect(jobs).toHaveLength(8);
    // Process everything at once, in shuffled order.
    const deps = syncDeps();
    await Promise.all(jobs.reverse().map((j) => processSyncJob(deps, j)));

    const inA = [...fake.contactsOf(pa).values()];
    const inB = [...fake.contactsOf(pb).values()];
    expect(inA).toHaveLength(4);
    expect(inB).toHaveLength(4);
    expect(new Set(inA.map((x) => x.hey_agent_lead_id))).toEqual(new Set(leadsA.map((l) => l.id)));
    expect(new Set(inB.map((x) => x.hey_agent_lead_id))).toEqual(new Set(leadsB.map((l) => l.id)));
    expect(inA.every((x) => x.company === 'A Corp')).toBe(true);
    expect(inB.every((x) => x.company === 'B Corp')).toBe(true);

    // Every lead points at a contact in its own portal, and not in the other.
    for (const l of leadsA) {
      const id = (await leadRow(l.id)).hubspotContactId!;
      expect(fake.contactsOf(pa).has(id)).toBe(true);
      expect([...fake.contactsOf(pb).values()].some((x) => x.hey_agent_lead_id === l.id)).toBe(
        false,
      );
    }
    // And the tokens used: calls for A's portal only ever carried A's token (the fake resolves
    // the portal from the token), so the log shows exactly the leads' own accounts.
    const callsByPortal = new Map<number, number>();
    for (const call of fake.crmCalls)
      callsByPortal.set(call.hubId, (callsByPortal.get(call.hubId) ?? 0) + 1);
    expect(callsByPortal.get(pa)).toBeGreaterThan(0);
    expect(callsByPortal.get(pb)).toBeGreaterThan(0);
  });

  it('cannot be tricked into sending one company\u2019s lead through another company', async () => {
    const a = await company('Portal Payload A');
    const b = await company('Portal Payload B');
    const pb = await connect(b);
    await connect(a);
    const leadA = await newLead(a);
    const jobA = await jobFor(leadA.id);
    queue.take();

    // A job whose payload names B's tenant but A's job ID: B cannot see A's job, so nothing happens.
    const outcome = await processSyncJob(syncDeps(), { tenantId: b.tenantId, jobId: jobA.id });
    expect(outcome).toMatchObject({ kind: 'skipped', reason: 'unknown_job' });
    expect(fake.contactsOf(pb).size).toBe(0);
    expect((await jobFor(leadA.id)).status).toBe('QUEUED');
  });

  it('keeps syncing the connected company when the other disconnects', async () => {
    const a = await company('Portal Disc A');
    const b = await company('Portal Disc B');
    const pa = await connect(a);
    const pb = await connect(b);
    await a.client.post(`${HS(a.tenantId)}/disconnect`);
    queue.take();
    const la = await newLead(a);
    const lb = await newLead(b);
    await drain();
    expect((await leadRow(la.id)).syncStatus).toBe('NOT_SYNCED');
    expect((await leadRow(lb.id)).syncStatus).toBe('SYNCED');
    expect(fake.contactsOf(pa).size).toBe(0);
    expect(fake.contactsOf(pb).size).toBe(1);
  });

  it('a company that reconnects a different portal syncs only to the new one', async () => {
    const a = await company('Portal Swap');
    const p1 = await connect(a);
    await a.client.post(`${HS(a.tenantId)}/disconnect`);
    const p2 = await connect(a);
    queue.take();
    await newLead(a);
    await drain();
    expect(fake.contactsOf(p1).size).toBe(0);
    expect(fake.contactsOf(p2).size).toBe(1);
  });
});

describe('field mapping API', () => {
  it('shows defaults, saves changes per company, and validates input', async () => {
    const a = await company('Map A');
    const b = await company('Map B');
    const res = await a.client.get(`${HS(a.tenantId)}/mappings`);
    expect(res.status).toBe(200);
    expect(res.body.mappings).toHaveLength(14);
    expect(res.body.mappings.every((m: { isDefault: boolean }) => m.isDefault)).toBe(true);
    expect(
      res.body.mappings.find((m: { localField: string }) => m.localField === 'postalCode'),
    ).toMatchObject({
      hubspotProperty: 'zip',
      overwritePolicy: 'IF_EMPTY',
    });

    await putMapping(a, 'source', { hubspotProperty: 'lead_origin', enabled: false });
    const mine = (await a.client.get(`${HS(a.tenantId)}/mappings`)).body.mappings.find(
      (m: { localField: string }) => m.localField === 'source',
    );
    expect(mine).toMatchObject({
      hubspotProperty: 'lead_origin',
      enabled: false,
      isDefault: false,
    });
    const theirs = (await b.client.get(`${HS(b.tenantId)}/mappings`)).body.mappings.find(
      (m: { localField: string }) => m.localField === 'source',
    );
    expect(theirs).toMatchObject({ hubspotProperty: 'hey_agent_lead_source', isDefault: true });

    const put = (body: unknown) =>
      a.client.agent
        .put(`/api/v1${HS(a.tenantId)}/mappings`)
        .set('Origin', 'http://localhost:5173')
        .set('x-heyagent-csrf', '1')
        .send(body as object);
    const row = {
      localField: 'city',
      hubspotProperty: 'city',
      overwritePolicy: 'ALWAYS',
      enabled: true,
    };
    expect((await put({ mappings: [{ ...row, hubspotProperty: 'Bad Name!' }] })).status).toBe(400);
    expect((await put({ mappings: [{ ...row, localField: 'notes' }] })).status).toBe(400);
    expect((await put({ mappings: [{ ...row, overwritePolicy: 'SOMETIMES' }] })).status).toBe(400);
    expect((await put({ mappings: [] })).status).toBe(400);
    expect((await put({ mappings: [row, row] })).status).toBe(400);
    const reserved = await put({ mappings: [{ ...row, hubspotProperty: 'hey_agent_lead_id' }] });
    expect(reserved.status).toBe(400);
    expect(reserved.body.error.code).toBe('RESERVED_PROPERTY');
    const dup = await put({
      mappings: [row, { ...row, localField: 'state', hubspotProperty: 'city' }],
    });
    expect(dup.body.error.code).toBe('DUPLICATE_PROPERTY');
  });

  it('is admin-only and company-scoped, and a disabled field is not sent', async () => {
    const c = await company('Map Perm');
    const portal = await connect(c);
    const agent = await seedFieldAgent(ctx, c.tenantId);
    const agentClient = await signIn(ctx, agent.email);
    expect((await agentClient.get(`${HS(c.tenantId)}/mappings`)).status).toBe(403);
    expect((await agentClient.get(`${HS(c.tenantId)}/sync`)).status).toBe(403);
    expect((await agentClient.post(`${HS(c.tenantId)}/sync/all`)).status).toBe(403);
    const other = await company('Map Perm Other');
    expect((await other.client.get(`${HS(c.tenantId)}/mappings`)).status).toBe(404);

    await putMapping(c, 'companyName', { enabled: false });
    const lead = await newLead(c, { companyName: 'Hidden Inc' });
    await drain();
    const contact = contactOf(portal, (await leadRow(lead.id)).hubspotContactId)!;
    expect(contact.company).toBeUndefined();
    expect(contact.firstname).toBeDefined();
  });

  it('writes to a custom property when the mapping says so', async () => {
    const c = await company('Map Custom');
    const portal = await connect(c);
    await newLead(c); // creates the managed properties first
    await drain();
    fake.propertiesOf(portal).add('lead_origin');
    await putMapping(c, 'source', { hubspotProperty: 'lead_origin' });
    const lead = await newLead(c, { source: 'Referral' });
    await drain();
    expect(contactOf(portal, (await leadRow(lead.id)).hubspotContactId)?.lead_origin).toBe(
      'Referral',
    );
  });
});

describe('manual sync endpoints', () => {
  it('syncs every existing lead after connecting', async () => {
    const c = await company('Sync All');
    await newLead(c);
    await newLead(c);
    expect((await c.client.post(`${HS(c.tenantId)}/sync/all`)).status).toBe(409);
    const portal = await connect(c);
    queue.take();
    const res = await c.client.post(`${HS(c.tenantId)}/sync/all`);
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ queued: 2 });
    await drain();
    expect(fake.contactsOf(portal).size).toBe(2);
    const overview = await c.client.get(`${HS(c.tenantId)}/sync`);
    expect(overview.body.summary).toMatchObject({ synced: 2, failed: 0, pending: 0 });
    const audited = await ctx.owner.auditLog.findFirst({
      where: { tenantId: c.tenantId, action: 'hubspot.sync_all' },
    });
    expect(audited?.metadata).toMatchObject({ queued: 2 });
  });

  it("cannot retry another company's job or sync another company's lead", async () => {
    const a = await company('Manual A');
    const b = await company('Manual B');
    await connect(a);
    await connect(b);
    const lead = await newLead(a);
    const job = await jobFor(lead.id);
    expect((await b.client.post(`${HS(b.tenantId)}/sync/jobs/${job.id}/retry`)).status).toBe(404);
    expect((await b.client.post(`${HS(b.tenantId)}/sync/leads/${lead.id}`)).status).toBe(404);
    expect((await b.client.post(`${HS(b.tenantId)}/sync/leads/not-a-uuid`)).status).toBe(400);
    // A queued job is not "failed", so it cannot be retried either.
    expect((await a.client.post(`${HS(a.tenantId)}/sync/jobs/${job.id}/retry`)).status).toBe(404);
  });
});

describe('recovering jobs the queue lost', () => {
  it('finds stale queued jobs across companies, and only those', async () => {
    const a = await company('Stale A');
    const b = await company('Stale B');
    await connect(a);
    await connect(b);
    const la = await newLead(a);
    const lb = await newLead(b);
    const lc = await newLead(b);
    const [ja, jb, jc] = await Promise.all([jobFor(la.id), jobFor(lb.id), jobFor(lc.id)]);
    const old = new Date(Date.now() - 10 * 60_000);
    await ctx.owner.syncJob.updateMany({
      where: { id: { in: [ja.id, jb.id] } },
      data: { updatedAt: old },
    });
    // jc is fresh; also a delayed retry that is not due yet.
    await ctx.owner.syncJob.update({
      where: { id: jb.id },
      data: { nextAttemptAt: new Date(Date.now() + 3600_000), updatedAt: old },
    });
    const stale = await listStaleJobs(ctx.db, 120, 1000);
    const ids = stale.map((s) => s.jobId);
    expect(ids).toContain(ja.id);
    expect(ids).not.toContain(jb.id);
    expect(ids).not.toContain(jc.id);
    expect(stale.find((s) => s.jobId === ja.id)?.tenantId).toBe(a.tenantId);
  });

  it('exposes nothing else to the application role', async () => {
    // The helper is the only way across tenants; direct reads still see no rows.
    expect(await ctx.db.syncJob.count()).toBe(0);
    expect(hashToken('x')).toBeTruthy();
  });
});

import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computeSignatureV3 } from '@hey-agent/hubspot-client';
import { FakeHubSpot, FAKE_CLIENT_SECRET } from './fake-hubspot';
import { createTestContext, registerCompany, signIn, type TestContext } from './helpers';

const fake = new FakeHubSpot();
let ctx: TestContext;
let portalSeq = 9_500_000 + Math.floor(Math.random() * 400_000);
const nextPortal = () => ++portalSeq;
const PUBLIC = 'https://api.test.example';
const BASE = '/api/v1/hubspot/extension';
const HS = (tenantId: string) => `/t/${tenantId}/hubspot`;

beforeAll(async () => {
  await fake.start();
  ctx = createTestContext(undefined, fake.baseUrl);
});
afterAll(async () => {
  await ctx.close();
  await fake.stop();
});

/** A request exactly as HubSpot's hubspot.fetch would send it: extra query params, v3 signature. */
function fromHubSpot(
  method: 'GET' | 'POST',
  path: string,
  query: Record<string, string>,
  opts: {
    body?: object;
    /** Sent instead of `body` (which is what gets signed), to simulate tampering. */
    sentBody?: object;
    secret?: string;
    timestamp?: number;
    tamper?: (q: URLSearchParams) => void;
  } = {},
) {
  const params = new URLSearchParams({
    ...query,
    userId: '4711',
    userEmail: 'rep@customer.example',
    appId: '123',
  });
  const rawBody = opts.body ? JSON.stringify(opts.body) : '';
  const timestamp = String(opts.timestamp ?? Date.now());
  const signed = `${PUBLIC}${BASE}${path}?${params}`;
  const signature = computeSignatureV3({
    secret: opts.secret ?? FAKE_CLIENT_SECRET,
    method,
    uri: signed,
    rawBody,
    timestamp,
  });
  opts.tamper?.(params); // changes what is sent after signing
  const url = `${BASE}${path}?${params}`;
  const r = method === 'GET' ? request(ctx.app).get(url) : request(ctx.app).post(url);
  r.set('X-HubSpot-Signature-v3', signature).set('X-HubSpot-Request-Timestamp', timestamp);
  return method === 'POST'
    ? r
        .set('content-type', 'application/json')
        .send(opts.sentBody ? JSON.stringify(opts.sentBody) : rawBody)
    : r;
}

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

/** A lead linked to a HubSpot contact, as if the sync had run. */
async function linkedLead(c: Company, contactId: string, extra: Record<string, unknown> = {}) {
  const res = await c.client.post(`/t/${c.tenantId}/leads`, {
    firstName: 'Casey',
    lastName: `Card-${randomUUID().slice(0, 4)}`,
    email: `casey-${randomUUID().slice(0, 6)}@example.com`,
    companyName: 'Cardigan Ltd',
    status: 'CONTACTED',
    ...extra,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  await ctx.owner.lead.update({
    where: { id: res.body.id },
    data: { hubspotContactId: contactId, syncStatus: 'SYNCED', lastSyncedAt: new Date() },
  });
  return res.body as { id: string; lastName: string };
}

describe('signature check', () => {
  it('rejects unsigned, mis-signed, stale and tampered requests', async () => {
    const c = await company('Ext Sig');
    const portal = await connect(c);
    const q = { objectId: '1', portalId: String(portal) };

    const unsigned = await request(ctx.app).get(`${BASE}/card?objectId=1&portalId=${portal}`);
    expect(unsigned.status).toBe(401);
    expect(unsigned.body.error.code).toBe('INVALID_SIGNATURE');
    expect(unsigned.headers['cache-control']).toBe('no-store');

    expect((await fromHubSpot('GET', '/card', q, { secret: 'not-our-secret' })).status).toBe(401);
    expect(
      (await fromHubSpot('GET', '/card', q, { timestamp: Date.now() - 6 * 60_000 })).status,
    ).toBe(401);
    expect(
      (await fromHubSpot('GET', '/card', q, { timestamp: Date.now() + 6 * 60_000 })).status,
    ).toBe(401);
    // Changing the portal after signing (to read another company) breaks the signature.
    const other = await connect(await company('Ext Sig Victim'));
    expect(
      (await fromHubSpot('GET', '/card', q, { tamper: (p) => p.set('portalId', String(other)) }))
        .status,
    ).toBe(401);
    expect(
      (await fromHubSpot('GET', '/card', q, { tamper: (p) => p.set('objectId', '2') })).status,
    ).toBe(401);
    // A POST whose body changed after signing.
    const forged = await fromHubSpot(
      'POST',
      '/home/claim-link',
      { portalId: String(portal) },
      { body: { a: 1 }, sentBody: { a: 2 } },
    );
    expect(forged.status).toBe(401);
    // Correctly signed: accepted.
    expect((await fromHubSpot('GET', '/card', q)).status).toBe(200);
  });

  it('is not satisfied by a Hey! Agent session cookie', async () => {
    const c = await company('Ext Cookie');
    const portal = await connect(c);
    const res = await c.client.agent.get(`${BASE}/card?objectId=1&portalId=${portal}`);
    expect(res.status).toBe(401);
  });

  it('needs a numeric portal ID', async () => {
    const res = await fromHubSpot('GET', '/home', { portalId: 'abc' });
    expect(res.status).toBe(400);
  });
});

describe('contact app card', () => {
  it('shows the linked lead, its visits and next follow-up, without private notes', async () => {
    const c = await company('Ext Card');
    const portal = await connect(c);
    const lead = await linkedLead(c, '5551');
    const first = await c.client.post(`/t/${c.tenantId}/leads/${lead.id}/visits`, {
      visitedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
      outcome: 'Left brochure',
      notes: 'PRIVATE: owner mentioned a competitor quote',
    });
    expect(first.status).toBe(201);
    const second = await c.client.post(`/t/${c.tenantId}/leads/${lead.id}/visits`, {
      outcome: 'Demo booked',
      nextFollowUpAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
    });
    expect(second.status).toBe(201);

    const res = await fromHubSpot('GET', '/card', { objectId: '5551', portalId: String(portal) });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      linked: true,
      lead: {
        id: lead.id,
        companyName: 'Cardigan Ltd',
        status: 'Contacted',
        syncStatus: 'SYNCED',
        openUrl: `http://localhost:5173/app/leads/${lead.id}`,
      },
      nextFollowUp: { overdue: false },
    });
    expect(res.body.visits.map((v: { outcome: string }) => v.outcome)).toEqual([
      'Demo booked',
      'Left brochure',
    ]);
    expect(res.body.visits[0].agent).toBe('Ada Admin');
    expect(JSON.stringify(res.body)).not.toContain('PRIVATE');
    expect(JSON.stringify(res.body)).not.toContain('competitor');
  });

  it('says a contact is not linked when no lead matches, or the lead was deleted', async () => {
    const c = await company('Ext Unlinked');
    const portal = await connect(c);
    const q = { portalId: String(portal) };
    expect((await fromHubSpot('GET', '/card', { ...q, objectId: '999' })).body).toEqual({
      linked: false,
    });
    const lead = await linkedLead(c, '6001');
    await c.client.agent
      .delete(`/api/v1/t/${c.tenantId}/leads/${lead.id}`)
      .set('Origin', 'http://localhost:5173')
      .set('x-heyagent-csrf', '1');
    expect((await fromHubSpot('GET', '/card', { ...q, objectId: '6001' })).body).toEqual({
      linked: false,
    });
  });

  it('answers 404 for a HubSpot account that is not connected, and for a disconnected one', async () => {
    const stranger = await fromHubSpot('GET', '/card', { objectId: '1', portalId: '1234567' });
    expect(stranger.status).toBe(404);
    expect(stranger.body.error.code).toBe('NOT_CONNECTED');

    const c = await company('Ext Disc');
    const portal = await connect(c);
    await linkedLead(c, '7001');
    expect(
      (await fromHubSpot('GET', '/card', { objectId: '7001', portalId: String(portal) })).status,
    ).toBe(200);
    await c.client.post(`${HS(c.tenantId)}/disconnect`);
    expect(
      (await fromHubSpot('GET', '/card', { objectId: '7001', portalId: String(portal) })).status,
    ).toBe(404);
  });

  it('never shows one company’s lead in another company’s HubSpot account (critical)', async () => {
    const a = await company('Ext Iso A');
    const b = await company('Ext Iso B');
    const pa = await connect(a);
    const pb = await connect(b);
    // Contact IDs are only unique within a HubSpot account: both companies use "8001".
    const leadA = await linkedLead(a, '8001', { companyName: 'Alpha Corp' });
    const leadB = await linkedLead(b, '8001', { companyName: 'Beta Corp' });
    const onlyA = await linkedLead(a, '8002', { companyName: 'Alpha Only' });

    const cardA = await fromHubSpot('GET', '/card', { objectId: '8001', portalId: String(pa) });
    const cardB = await fromHubSpot('GET', '/card', { objectId: '8001', portalId: String(pb) });
    expect(cardA.body.lead).toMatchObject({ id: leadA.id, companyName: 'Alpha Corp' });
    expect(cardB.body.lead).toMatchObject({ id: leadB.id, companyName: 'Beta Corp' });
    // Company A's other contact does not exist in B's account.
    const missing = await fromHubSpot('GET', '/card', { objectId: '8002', portalId: String(pb) });
    expect(missing.body).toEqual({ linked: false });
    expect(JSON.stringify(missing.body)).not.toContain(onlyA.id);
    expect(JSON.stringify(cardB.body)).not.toContain('Alpha');
  });
});

describe('App Home', () => {
  it('summarises a connected account', async () => {
    const c = await company('Ext Home');
    const portal = await connect(c);
    await linkedLead(c, '9001');
    await linkedLead(c, '9002');
    const failed = await c.client.post(`/t/${c.tenantId}/leads`, {
      firstName: 'F',
      lastName: 'Ailed',
    });
    await ctx.owner.lead.update({ where: { id: failed.body.id }, data: { syncStatus: 'FAILED' } });
    const res = await fromHubSpot('GET', '/home', { portalId: String(portal) });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      state: 'connected',
      companyName: 'Ext Home',
      counts: { synced: 2, failed: 1 },
      manageUrl: 'http://localhost:5173/app/hubspot',
    });
  });

  it('reports not connected for an unknown account', async () => {
    const res = await fromHubSpot('GET', '/home', { portalId: '2468013' });
    expect(res.body.state).toBe('not_connected');
  });

  it('finishes a Marketplace install: pending, claim link, claim, connected', async () => {
    const portal = nextPortal();
    // HubSpot installs the app (no state): credentials are parked, nobody is signed in.
    await request(ctx.app)
      .get('/api/v1/hubspot/oauth/callback')
      .query({ code: fake.issueCode(portal), returnUrl: 'https://app.hubspot.com/finalize' })
      .redirects(0);

    const home = await fromHubSpot('GET', '/home', { portalId: String(portal) });
    expect(home.body.state).toBe('pending');
    expect(JSON.stringify(home.body)).not.toMatch(/claim|token/i); // GET never reveals a token

    const link = await fromHubSpot('POST', '/home/claim-link', { portalId: String(portal) });
    expect(link.status).toBe(200);
    const url = new URL(link.body.url);
    expect(`${url.origin}${url.pathname}`).toBe('http://localhost:5173/app/hubspot');
    const token = new URLSearchParams(url.hash.slice(1)).get('claim')!;
    expect(token.length).toBeGreaterThan(30);

    const c = await company('Ext Claim');
    expect((await c.client.post(`${HS(c.tenantId)}/claim`, { token })).status).toBe(200);
    const after = await fromHubSpot('GET', '/home', { portalId: String(portal) });
    expect(after.body).toMatchObject({ state: 'connected', companyName: 'Ext Claim' });
    // Once connected, no more claim links for this account.
    const again = await fromHubSpot('POST', '/home/claim-link', { portalId: String(portal) });
    expect(again.status).toBe(409);
  });

  it('issues only the newest claim link', async () => {
    const portal = nextPortal();
    await request(ctx.app)
      .get('/api/v1/hubspot/oauth/callback')
      .query({ code: fake.issueCode(portal) })
      .redirects(0);
    const tokenOf = async () =>
      new URLSearchParams(
        new URL(
          (await fromHubSpot('POST', '/home/claim-link', { portalId: String(portal) })).body.url,
        ).hash.slice(1),
      ).get('claim')!;
    const first = await tokenOf();
    const second = await tokenOf();
    const c = await company('Ext Claim2');
    expect((await c.client.post(`${HS(c.tenantId)}/claim`, { token: first })).status).toBe(400);
    expect((await c.client.post(`${HS(c.tenantId)}/claim`, { token: second })).status).toBe(200);
  });

  it('has no claim link when nothing is waiting', async () => {
    const res = await fromHubSpot('POST', '/home/claim-link', { portalId: '1357911' });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOTHING_PENDING');
  });
});

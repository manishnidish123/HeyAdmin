import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createTestContext,
  registerCompany,
  seedFieldAgent,
  signIn,
  type TestContext,
} from './helpers';

let ctx: TestContext;
let a: Awaited<ReturnType<typeof registerCompany>>;
let b: Awaited<ReturnType<typeof registerCompany>>;
let admin: Awaited<ReturnType<typeof signIn>>;
let adminB: Awaited<ReturnType<typeof signIn>>;
let agent: Awaited<ReturnType<typeof seedFieldAgent>>;
let agentClient: Awaited<ReturnType<typeof signIn>>;

const base = (t: string) => `/t/${t}/territories`;
const create = (body: object, client = admin, tenant = () => a.tenantId) =>
  client.post(base(tenant()), body);
const remove = (client: typeof admin, path: string) =>
  client.agent
    .delete(`/api/v1${path}`)
    .set('Origin', 'http://localhost:5173')
    .set('x-heyagent-csrf', '1');

beforeAll(async () => {
  ctx = createTestContext();
  a = await registerCompany(ctx, 'Terr A');
  b = await registerCompany(ctx, 'Terr B');
  admin = await signIn(ctx, a.email);
  adminB = await signIn(ctx, b.email);
  agent = await seedFieldAgent(ctx, a.tenantId);
  agentClient = await signIn(ctx, agent.email);
});
afterAll(async () => {
  await ctx.close();
});

describe('creating and editing', () => {
  it('creates a territory with an optional map area and returns numbers', async () => {
    const res = await create({
      name: 'North Zone',
      description: 'Everything north of the river',
      centerLat: 51.5072,
      centerLng: -0.1276,
      radiusM: 5000,
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      name: 'North Zone',
      centerLat: 51.5072,
      centerLng: -0.1276,
      radiusM: 5000,
      agentCount: 0,
    });
  });

  it('works without a map area', async () => {
    const res = await create({ name: 'No Map' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ centerLat: null, centerLng: null, radiusM: null });
  });

  it.each([
    ['short name', { name: 'x' }],
    ['partial area', { name: 'Partial', centerLat: 10 }],
    ['latitude out of range', { name: 'Bad Lat', centerLat: 91, centerLng: 0, radiusM: 10 }],
    ['longitude out of range', { name: 'Bad Lng', centerLat: 0, centerLng: 181, radiusM: 10 }],
    ['zero radius', { name: 'Zero R', centerLat: 0, centerLng: 0, radiusM: 0 }],
    ['non-number latitude', { name: 'Str', centerLat: 'x', centerLng: 0, radiusM: 10 }],
  ])('rejects %s', async (_label, body) => {
    expect((await create(body)).status).toBe(400);
  });

  it('enforces unique names per company, case-insensitively, but not across companies', async () => {
    expect((await create({ name: 'Unique One' })).status).toBe(201);
    const dup = await create({ name: 'unique one' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('TERRITORY_NAME_TAKEN');
    expect((await create({ name: 'Unique One' }, adminB, () => b.tenantId)).status).toBe(201);
  });

  it('updates fields, clears the area, and rejects a rename onto an existing name', async () => {
    const t = (await create({ name: 'Editable', centerLat: 1, centerLng: 1, radiusM: 100 })).body;
    const patched = await admin.patch(`${base(a.tenantId)}/${t.id}`, {
      description: 'updated',
      centerLat: null,
      centerLng: null,
      radiusM: null,
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ description: 'updated', centerLat: null, radiusM: null });

    expect((await admin.patch(`${base(a.tenantId)}/${t.id}`, { centerLat: 5 })).status).toBe(400);
    expect((await admin.patch(`${base(a.tenantId)}/${t.id}`, {})).status).toBe(400);
    const clash = await admin.patch(`${base(a.tenantId)}/${t.id}`, { name: 'Unique One' });
    expect(clash.status).toBe(409);
    expect(
      (await admin.patch(`${base(a.tenantId)}/${randomUUID()}`, { name: 'Ghost' })).status,
    ).toBe(404);
  });
});

describe('assignment and visibility', () => {
  let territory: { id: string };
  let hidden: { id: string };
  beforeAll(async () => {
    territory = (await create({ name: 'Assigned Zone' })).body;
    hidden = (await create({ name: 'Unassigned Zone' })).body;
  });

  it('assigns idempotently and lists agents for admins', async () => {
    const url = `${base(a.tenantId)}/${territory.id}/agents`;
    expect((await admin.post(url, { memberId: agent.memberId })).status).toBe(204);
    expect((await admin.post(url, { memberId: agent.memberId })).status).toBe(204);
    const detail = await admin.get(`${base(a.tenantId)}/${territory.id}`);
    expect(detail.body.agentCount).toBe(1);
    expect(detail.body.agents).toEqual([
      expect.objectContaining({ memberId: agent.memberId, email: agent.email }),
    ]);
    const audits = await ctx.owner.auditLog.count({
      where: { tenantId: a.tenantId, action: 'territory.agent_assigned', entityId: territory.id },
    });
    expect(audits).toBe(1); // the repeat did nothing, so it was not audited again
  });

  it('shows a field agent only their assigned territories, without colleague details', async () => {
    const list = await agentClient.get(base(a.tenantId));
    expect(list.status).toBe(200);
    const names = list.body.territories.map((t: { name: string }) => t.name);
    expect(names).toEqual(['Assigned Zone']);

    const own = await agentClient.get(`${base(a.tenantId)}/${territory.id}`);
    expect(own.status).toBe(200);
    expect(own.body.agents).toEqual([]);
    expect((await agentClient.get(`${base(a.tenantId)}/${hidden.id}`)).status).toBe(404);
  });

  it('forbids field agents from every write', async () => {
    const t = base(a.tenantId);
    expect((await agentClient.post(t, { name: 'Sneaky' })).status).toBe(403);
    expect((await agentClient.patch(`${t}/${territory.id}`, { name: 'Renamed' })).status).toBe(403);
    expect((await remove(agentClient, `${t}/${territory.id}`)).status).toBe(403);
    expect(
      (await agentClient.post(`${t}/${hidden.id}/agents`, { memberId: agent.memberId })).status,
    ).toBe(403);
  });

  it('refuses inactive members, unknown members and members from another company', async () => {
    const url = `${base(a.tenantId)}/${hidden.id}/agents`;
    const other = await seedFieldAgent(ctx, a.tenantId);
    await ctx.owner.tenantMember.update({
      where: { id: other.memberId },
      data: { status: 'DEACTIVATED' },
    });
    const inactive = await admin.post(url, { memberId: other.memberId });
    expect(inactive.status).toBe(409);
    expect(inactive.body.error.code).toBe('MEMBER_NOT_ACTIVE');
    expect((await admin.post(url, { memberId: randomUUID() })).status).toBe(404);
    expect((await admin.post(url, { memberId: b.memberId })).status).toBe(404);
    expect((await admin.post(url, { memberId: 'nope' })).status).toBe(400);
  });

  it('unassigns, and 404s when nothing was assigned', async () => {
    const url = `${base(a.tenantId)}/${territory.id}/agents/${agent.memberId}`;
    expect((await remove(admin, url)).status).toBe(204);
    expect((await remove(admin, url)).status).toBe(404);
    expect((await agentClient.get(base(a.tenantId))).body.territories).toEqual([]);
  });
});

describe('cross-tenant isolation', () => {
  it("never lets company B see or touch company A's territories", async () => {
    const t = (await create({ name: 'Private To A' })).body;
    expect((await adminB.get(base(a.tenantId))).status).toBe(404);
    // Using B's own URL with A's id: not found, nothing changes.
    expect((await adminB.get(`${base(b.tenantId)}/${t.id}`)).status).toBe(404);
    expect((await adminB.patch(`${base(b.tenantId)}/${t.id}`, { name: 'Hijacked' })).status).toBe(
      404,
    );
    expect((await remove(adminB, `${base(b.tenantId)}/${t.id}`)).status).toBe(404);
    expect(
      (await adminB.post(`${base(b.tenantId)}/${t.id}/agents`, { memberId: b.memberId })).status,
    ).toBe(404);
    const still = await admin.get(`${base(a.tenantId)}/${t.id}`);
    expect(still.body.name).toBe('Private To A');
    const listB = await adminB.get(base(b.tenantId));
    expect(listB.body.territories.map((x: { name: string }) => x.name)).not.toContain(
      'Private To A',
    );
  });
});

describe('deleting', () => {
  it('soft-deletes, frees the name and removes assignments', async () => {
    const t = (await create({ name: 'Short Lived' })).body;
    await admin.post(`${base(a.tenantId)}/${t.id}/agents`, { memberId: agent.memberId });
    expect((await remove(admin, `${base(a.tenantId)}/${t.id}`)).status).toBe(204);
    expect((await admin.get(`${base(a.tenantId)}/${t.id}`)).status).toBe(404);
    const row = await ctx.owner.territory.findUniqueOrThrow({ where: { id: t.id } });
    expect(row.deletedAt).not.toBeNull();
    expect(await ctx.owner.agentTerritory.count({ where: { territoryId: t.id } })).toBe(0);
    expect((await create({ name: 'Short Lived' })).status).toBe(201);
  });

  it('is blocked while active leads reference the territory', async () => {
    const t = (await create({ name: 'Has Leads' })).body;
    const lead = await ctx.owner.lead.create({
      data: {
        tenantId: a.tenantId,
        createdById: a.memberId,
        firstName: 'Lee',
        lastName: 'Lead',
        territoryId: t.id,
      },
    });
    const blocked = await remove(admin, `${base(a.tenantId)}/${t.id}`);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('TERRITORY_HAS_LEADS');
    expect(blocked.body.error.details).toEqual({ leads: 1 });

    await ctx.owner.lead.update({ where: { id: lead.id }, data: { deletedAt: new Date() } });
    expect((await remove(admin, `${base(a.tenantId)}/${t.id}`)).status).toBe(204);
  });

  it('records audit events', async () => {
    const actions = new Set(
      (
        await ctx.owner.auditLog.findMany({
          where: { tenantId: a.tenantId },
          select: { action: true },
        })
      ).map((x) => x.action),
    );
    for (const act of [
      'territory.created',
      'territory.updated',
      'territory.deleted',
      'territory.agent_assigned',
      'territory.agent_unassigned',
    ])
      expect(actions.has(act)).toBe(true);
  });
});

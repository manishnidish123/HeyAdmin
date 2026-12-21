import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createTestContext,
  registerCompany,
  seedFieldAgent,
  signIn,
  uniqueEmail,
  type TestContext,
} from './helpers';

type Client = Awaited<ReturnType<typeof signIn>>;
let ctx: TestContext;
let a: Awaited<ReturnType<typeof registerCompany>>;
let b: Awaited<ReturnType<typeof registerCompany>>;
let admin: Client;
let adminB: Client;
let fay: Awaited<ReturnType<typeof seedFieldAgent>>;
let gus: Awaited<ReturnType<typeof seedFieldAgent>>;
let fayC: Client;
let gusC: Client;
let territoryId: string;
let otherTerritoryId: string;

const L = (t: string) => `/t/${t}/leads`;
const del = (c: Client, path: string) =>
  c.agent
    .delete(`/api/v1${path}`)
    .set('Origin', 'http://localhost:5173')
    .set('x-heyagent-csrf', '1');
const lead = (over: object = {}) => ({
  firstName: 'Lee',
  lastName: `Lead${randomUUID().slice(0, 6)}`,
  ...over,
});

beforeAll(async () => {
  ctx = createTestContext();
  a = await registerCompany(ctx, 'Lead A');
  b = await registerCompany(ctx, 'Lead B');
  admin = await signIn(ctx, a.email);
  adminB = await signIn(ctx, b.email);
  fay = await seedFieldAgent(ctx, a.tenantId);
  gus = await seedFieldAgent(ctx, a.tenantId);
  fayC = await signIn(ctx, fay.email);
  gusC = await signIn(ctx, gus.email);
  territoryId = (await admin.post(`/t/${a.tenantId}/territories`, { name: 'Fay Zone' })).body.id;
  otherTerritoryId = (await admin.post(`/t/${a.tenantId}/territories`, { name: 'Other Zone' })).body
    .id;
  await admin.post(`/t/${a.tenantId}/territories/${territoryId}/agents`, {
    memberId: fay.memberId,
  });
});
afterAll(async () => {
  await ctx.close();
});

describe('creating leads', () => {
  it('creates a lead and stores normalised email and phone', async () => {
    const res = await admin.post(
      L(a.tenantId),
      lead({ email: ' Pat@Example.COM ', phone: '+1 (555) 010-0199', companyName: 'Initech' }),
    );
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      email: 'pat@example.com',
      status: 'NEW',
      syncStatus: 'NOT_SYNCED',
      assignedTo: null,
    });
    const row = await ctx.owner.lead.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(row.emailNormalized).toBe('pat@example.com');
    expect(row.phoneNormalized).toBe('15550100199');
    expect(row.createdById).toBe(a.memberId);
  });

  it.each([
    ['missing last name', { firstName: 'Lee' }],
    ['blank first name', { firstName: ' ', lastName: 'X' }],
    ['bad email', lead({ email: 'nope' })],
    ['bad phone chars', lead({ phone: 'call me' })],
    ['too few digits', lead({ phone: '123' })],
    ['unknown status', lead({ status: 'HOT' })],
    ['overlong notes', lead({ notes: 'x'.repeat(2001) })],
    ['non-uuid territory', lead({ territoryId: 'abc' })],
  ])('rejects %s', async (_l, body) => {
    expect((await admin.post(L(a.tenantId), body)).status).toBe(400);
  });

  it('treats blank optional fields as empty', async () => {
    const res = await admin.post(L(a.tenantId), lead({ email: '', phone: '', companyName: '  ' }));
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ email: null, phone: null, companyName: null });
  });

  it('auto-assigns to a field agent, who cannot choose another assignee', async () => {
    const res = await fayC.post(L(a.tenantId), lead({ assignedMemberId: gus.memberId }));
    expect(res.status).toBe(201);
    expect(res.body.assignedTo.id).toBe(fay.memberId);
  });

  it('limits field agents to their own territories', async () => {
    expect((await fayC.post(L(a.tenantId), lead({ territoryId }))).status).toBe(201);
    const bad = await fayC.post(L(a.tenantId), lead({ territoryId: otherTerritoryId }));
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('INVALID_TERRITORY');
  });

  it('only lets admins assign, and only to active members of the same company', async () => {
    expect(
      (await admin.post(L(a.tenantId), lead({ assignedMemberId: gus.memberId }))).body.assignedTo
        .id,
    ).toBe(gus.memberId);
    expect((await admin.post(L(a.tenantId), lead({ assignedMemberId: b.memberId }))).status).toBe(
      400,
    );
    const off = await seedFieldAgent(ctx, a.tenantId);
    await ctx.owner.tenantMember.update({
      where: { id: off.memberId },
      data: { status: 'DEACTIVATED' },
    });
    expect((await admin.post(L(a.tenantId), lead({ assignedMemberId: off.memberId }))).status).toBe(
      400,
    );
  });

  it("cannot use another company's territory", async () => {
    const theirs = (await adminB.post(`/t/${b.tenantId}/territories`, { name: 'B Zone' })).body.id;
    expect((await admin.post(L(a.tenantId), lead({ territoryId: theirs }))).status).toBe(400);
  });
});

describe('duplicate detection', () => {
  it('returns 409 with candidates for the same email (any case) and phone (any format)', async () => {
    const first = (
      await admin.post(L(a.tenantId), lead({ email: 'dup@example.com', phone: '555-010-0111' }))
    ).body;
    const byEmail = await admin.post(L(a.tenantId), lead({ email: 'DUP@example.com' }));
    expect(byEmail.status).toBe(409);
    expect(byEmail.body.error.code).toBe('DUPLICATE_LEAD');
    expect(byEmail.body.error.details.candidates[0]).toMatchObject({
      id: first.id,
      matchedOn: ['email'],
    });
    const byPhone = await admin.post(L(a.tenantId), lead({ phone: '(555) 010 0111' }));
    expect(byPhone.status).toBe(409);
    expect(byPhone.body.error.details.candidates[0].matchedOn).toEqual(['phone']);
  });

  it('creates anyway with ?force=true and records that in the audit log', async () => {
    const res = await admin.post(`${L(a.tenantId)}?force=true`, lead({ email: 'dup@example.com' }));
    expect(res.status).toBe(201);
    const forced = await ctx.owner.auditLog.findFirst({
      where: { entityId: res.body.id, action: 'lead.created' },
    });
    expect(forced?.metadata).toMatchObject({ forcedDuplicate: true });
  });

  it('ignores deleted leads and never matches across companies', async () => {
    const email = uniqueEmail('gone');
    const created = (await admin.post(L(a.tenantId), lead({ email }))).body;
    expect((await adminB.post(L(b.tenantId), lead({ email }))).status).toBe(201);
    expect((await del(admin, `${L(a.tenantId)}/${created.id}`)).status).toBe(204);
    expect((await admin.post(L(a.tenantId), lead({ email }))).status).toBe(201);
  });

  it("masks other agents' leads for a field agent (no id, no contact details)", async () => {
    const email = uniqueEmail('secret');
    await admin.post(
      L(a.tenantId),
      lead({
        firstName: 'Sam',
        lastName: 'Secret',
        email,
        phone: '555-010-0222',
        assignedMemberId: gus.memberId,
      }),
    );
    const res = await fayC.post(L(a.tenantId), lead({ email }));
    expect(res.status).toBe(409);
    expect(res.body.error.details.candidates[0]).toEqual(
      expect.objectContaining({
        id: null,
        name: 'Sam S.',
        email: null,
        phone: null,
        assignedTo: null,
        ownedByYou: false,
      }),
    );
  });

  it('on update, only warns about a changed value and supports force', async () => {
    const e1 = uniqueEmail('u1');
    const e2 = uniqueEmail('u2');
    await admin.post(L(a.tenantId), lead({ email: e1 }));
    const second = (await admin.post(L(a.tenantId), lead({ email: e2 }))).body;
    expect((await admin.patch(`${L(a.tenantId)}/${second.id}`, { notes: 'fine' })).status).toBe(
      200,
    );
    expect((await admin.patch(`${L(a.tenantId)}/${second.id}`, { email: e1 })).status).toBe(409);
    expect(
      (await admin.patch(`${L(a.tenantId)}/${second.id}?force=true`, { email: e1 })).status,
    ).toBe(200);
  });
});

describe('listing, search and scope', () => {
  let adminLead: { id: string };
  beforeAll(async () => {
    adminLead = (
      await admin.post(
        L(a.tenantId),
        lead({
          firstName: 'Zelda',
          lastName: 'Zoom',
          companyName: 'Zebra Corp',
          status: 'QUALIFIED',
          territoryId,
          assignedMemberId: fay.memberId,
        }),
      )
    ).body;
  });

  it('filters by status, territory, agent and free text; paginates; sorts', async () => {
    const byStatus = await admin.get(`${L(a.tenantId)}?status=QUALIFIED`);
    expect(byStatus.body.items.every((l: { status: string }) => l.status === 'QUALIFIED')).toBe(
      true,
    );
    expect(
      (
        await admin.get(`${L(a.tenantId)}?territoryId=${territoryId}&agentId=${fay.memberId}`)
      ).body.items.map((l: { id: string }) => l.id),
    ).toContain(adminLead.id);
    expect((await admin.get(`${L(a.tenantId)}?q=zebra`)).body.total).toBe(1);
    expect((await admin.get(`${L(a.tenantId)}?q=ZELDA`)).body.items[0].id).toBe(adminLead.id);
    const page = await admin.get(`${L(a.tenantId)}?pageSize=2&page=2&sort=name`);
    expect(page.body).toMatchObject({ page: 2, pageSize: 2 });
    expect(page.body.items).toHaveLength(2);
    expect(page.body.total).toBeGreaterThan(4);
    expect((await admin.get(`${L(a.tenantId)}?pageSize=1000`)).status).toBe(400);
    expect((await admin.get(`${L(a.tenantId)}?status=BOGUS`)).status).toBe(400);
  });

  it('searches by phone digits', async () => {
    const p = (await admin.post(L(a.tenantId), lead({ phone: '+44 20 7946 0958' }))).body;
    const res = await admin.get(`${L(a.tenantId)}?q=7946`);
    expect(res.body.items.map((l: { id: string }) => l.id)).toContain(p.id);
  });

  it('treats search text literally (no wildcard or injection effects)', async () => {
    const res = await admin.get(`${L(a.tenantId)}?q=${encodeURIComponent("%' OR 1=1 --")}`);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(0);
  });

  it('shows a field agent only leads assigned to them, ignoring the agentId filter', async () => {
    const mine = await fayC.get(L(a.tenantId));
    expect(
      mine.body.items.every(
        (l: { assignedTo: { id: string } }) => l.assignedTo.id === fay.memberId,
      ),
    ).toBe(true);
    const spy = await fayC.get(`${L(a.tenantId)}?agentId=${gus.memberId}`);
    expect(
      spy.body.items.every((l: { assignedTo: { id: string } }) => l.assignedTo.id === fay.memberId),
    ).toBe(true);
    expect((await gusC.get(`${L(a.tenantId)}/${adminLead.id}`)).status).toBe(404);
    expect((await fayC.get(`${L(a.tenantId)}/${adminLead.id}`)).status).toBe(200);
  });

  it('is invisible to the other company, whatever the URL', async () => {
    expect((await adminB.get(L(a.tenantId))).status).toBe(404);
    expect((await adminB.get(`${L(b.tenantId)}/${adminLead.id}`)).status).toBe(404);
    expect((await adminB.patch(`${L(b.tenantId)}/${adminLead.id}`, { notes: 'x' })).status).toBe(
      404,
    );
    expect((await del(adminB, `${L(b.tenantId)}/${adminLead.id}`)).status).toBe(404);
    expect(
      (await adminB.get(L(b.tenantId))).body.items.map((l: { id: string }) => l.id),
    ).not.toContain(adminLead.id);
  });
});

describe('updating, assigning, deleting', () => {
  it('lets an agent edit their own lead but not reassign it; admins can', async () => {
    const mine = (await fayC.post(L(a.tenantId), lead())).body;
    const edit = await fayC.patch(`${L(a.tenantId)}/${mine.id}`, {
      status: 'CONTACTED',
      notes: 'called',
    });
    expect(edit.status).toBe(200);
    expect(edit.body).toMatchObject({ status: 'CONTACTED', notes: 'called' });
    expect(
      (await fayC.patch(`${L(a.tenantId)}/${mine.id}`, { assignedMemberId: gus.memberId })).status,
    ).toBe(403);
    expect(
      (await fayC.post(`${L(a.tenantId)}/${mine.id}/assign`, { memberId: gus.memberId })).status,
    ).toBe(403);
    const moved = await admin.post(`${L(a.tenantId)}/${mine.id}/assign`, {
      memberId: gus.memberId,
    });
    expect(moved.body.assignedTo.id).toBe(gus.memberId);
    expect((await fayC.get(`${L(a.tenantId)}/${mine.id}`)).status).toBe(404);
    expect((await gusC.get(`${L(a.tenantId)}/${mine.id}`)).status).toBe(200);
    expect(
      (await admin.post(`${L(a.tenantId)}/${mine.id}/assign`, { memberId: null })).body.assignedTo,
    ).toBeNull();
    expect(
      (await admin.post(`${L(a.tenantId)}/${mine.id}/assign`, { memberId: b.memberId })).status,
    ).toBe(400);
  });

  it('rejects empty patches and only admins delete', async () => {
    const mine = (await fayC.post(L(a.tenantId), lead())).body;
    expect((await fayC.patch(`${L(a.tenantId)}/${mine.id}`, {})).status).toBe(400);
    expect((await del(fayC, `${L(a.tenantId)}/${mine.id}`)).status).toBe(403);
    expect((await del(admin, `${L(a.tenantId)}/${mine.id}`)).status).toBe(204);
    expect((await del(admin, `${L(a.tenantId)}/${mine.id}`)).status).toBe(404);
    expect((await admin.get(`${L(a.tenantId)}/${mine.id}`)).status).toBe(404);
    expect((await admin.get(`${L(a.tenantId)}/not-a-uuid`)).status).toBe(404);
  });
});

describe('visits and follow-ups', () => {
  let target: { id: string };
  const V = (id: string) => `${L(a.tenantId)}/${id}/visits`;
  const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
  const HOUR = 3_600_000;

  beforeAll(async () => {
    target = (await admin.post(L(a.tenantId), lead({ assignedMemberId: fay.memberId }))).body;
  });

  it('logs a visit as the signed-in member and lists newest first', async () => {
    const v1 = await fayC.post(V(target.id), {
      visitedAt: iso(-48 * HOUR),
      outcome: 'No answer',
      notes: 'left card',
    });
    expect(v1.status).toBe(201);
    expect(v1.body.by.id).toBe(fay.memberId);
    await fayC.post(V(target.id), { visitedAt: iso(-24 * HOUR), outcome: 'Interested' });
    const list = await fayC.get(V(target.id));
    expect(list.body.visits.map((v: { outcome: string }) => v.outcome)).toEqual([
      'Interested',
      'No answer',
    ]);
  });

  it('validates visit dates', async () => {
    expect((await fayC.post(V(target.id), { visitedAt: iso(2 * HOUR) })).body.error.code).toBe(
      'VISIT_IN_FUTURE',
    );
    expect(
      (await fayC.post(V(target.id), { visitedAt: iso(-HOUR), nextFollowUpAt: iso(-2 * HOUR) }))
        .status,
    ).toBe(400);
    expect((await fayC.post(V(target.id), { visitedAt: 'yesterday' })).status).toBe(400);
  });

  it("hides other agents' leads and other companies' leads from visit endpoints", async () => {
    expect((await gusC.get(V(target.id))).status).toBe(404);
    expect((await gusC.post(V(target.id), {})).status).toBe(404);
    expect((await adminB.post(`${L(b.tenantId)}/${target.id}/visits`, {})).status).toBe(404);
  });

  it('keeps only the latest visit follow-up pending, and flags overdue ones', async () => {
    const lonely = (await admin.post(L(a.tenantId), lead({ assignedMemberId: fay.memberId }))).body;
    const old = await fayC.post(V(lonely.id), {
      visitedAt: iso(-72 * HOUR),
      nextFollowUpAt: iso(-48 * HOUR),
    });
    let fu = await fayC.get(`/t/${a.tenantId}/follow-ups`);
    expect(fu.body.followUps.find((f: { leadId: string }) => f.leadId === lonely.id)).toMatchObject(
      { overdue: true },
    );

    // A newer visit without a follow-up supersedes the old one.
    await fayC.post(V(lonely.id), { visitedAt: iso(-HOUR) });
    fu = await fayC.get(`/t/${a.tenantId}/follow-ups`);
    expect(
      fu.body.followUps.find((f: { leadId: string }) => f.leadId === lonely.id),
    ).toBeUndefined();

    // ...and a newer follow-up in the future is pending but not overdue.
    await fayC.post(V(lonely.id), { visitedAt: iso(-60_000), nextFollowUpAt: iso(48 * HOUR) });
    fu = await fayC.get(`/t/${a.tenantId}/follow-ups`);
    expect(fu.body.followUps.find((f: { leadId: string }) => f.leadId === lonely.id)).toMatchObject(
      { overdue: false },
    );
    expect(old.status).toBe(201);
  });

  it('scopes follow-ups and dashboard counts by role and company', async () => {
    const fayFu = (await fayC.get(`/t/${a.tenantId}/follow-ups`)).body.followUps;
    const gusFu = (await gusC.get(`/t/${a.tenantId}/follow-ups`)).body.followUps;
    expect(gusFu).toEqual([]);
    expect(fayFu.length).toBeGreaterThan(0);
    const adminFu = (await admin.get(`/t/${a.tenantId}/follow-ups`)).body.followUps;
    expect(adminFu.length).toBeGreaterThanOrEqual(fayFu.length);
    expect((await adminB.get(`/t/${b.tenantId}/follow-ups`)).body.followUps).toEqual([]);

    const dash = (await fayC.get(`/t/${a.tenantId}/dashboard`)).body;
    expect(dash.counts.followUpsDue).toBe(
      fayFu.filter((f: { overdue: boolean }) => f.overdue).length,
    );
  });

  it('lets agents edit their own visits only; admins any', async () => {
    const adminVisit = (await admin.post(V(target.id), { outcome: 'Admin drop-in' })).body;
    const fayVisit = (await fayC.post(V(target.id), { outcome: 'Mine' })).body;
    const VP = (id: string) => `/t/${a.tenantId}/visits/${id}`;
    expect((await fayC.patch(VP(adminVisit.id), { notes: 'hack' })).status).toBe(404);
    const ok = await fayC.patch(VP(fayVisit.id), {
      notes: 'updated',
      nextFollowUpAt: iso(24 * HOUR),
    });
    expect(ok.status).toBe(200);
    expect(ok.body.notes).toBe('updated');
    expect(
      (await admin.patch(VP(fayVisit.id), { nextFollowUpAt: null })).body.nextFollowUpAt,
    ).toBeNull();
    expect((await fayC.patch(VP(fayVisit.id), {})).status).toBe(400);
    expect(
      (await adminB.patch(`/t/${b.tenantId}/visits/${fayVisit.id}`, { notes: 'x' })).status,
    ).toBe(404);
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
      'lead.created',
      'lead.updated',
      'lead.assigned',
      'lead.deleted',
      'visit.created',
      'visit.updated',
    ])
      expect(actions.has(act)).toBe(true);
  });
});

describe('integration with territories', () => {
  it('blocks territory deletion while it has active leads, via the real API', async () => {
    const t = (await admin.post(`/t/${a.tenantId}/territories`, { name: 'Busy Zone' })).body;
    const l = (await admin.post(L(a.tenantId), lead({ territoryId: t.id }))).body;
    expect((await del(admin, `/t/${a.tenantId}/territories/${t.id}`)).status).toBe(409);
    await del(admin, `${L(a.tenantId)}/${l.id}`);
    expect((await del(admin, `/t/${a.tenantId}/territories/${t.id}`)).status).toBe(204);
  });
});

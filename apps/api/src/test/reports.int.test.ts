import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { csvCell, toCsv } from '../modules/reports/csv';
import {
  createTestContext,
  registerCompany,
  seedFieldAgent,
  signIn,
  type TestContext,
} from './helpers';

let ctx: TestContext;
beforeAll(() => {
  ctx = createTestContext();
});
afterAll(async () => {
  await ctx.close();
});

const R = (tenantId: string, name: string, qs = '') => `/t/${tenantId}/reports/${name}${qs}`;
const row = (body: { rows: Record<string, unknown>[] }, key: string, value: unknown) =>
  body.rows.find((r) => r[key] === value);

/** A company with an admin, two named agents, two territories, leads and visits. */
async function seedCompany(label: string) {
  const reg = await registerCompany(ctx, `Reports ${label}`);
  const admin = await signIn(ctx, reg.email);
  const mk = async (name: string) => {
    const a = await seedFieldAgent(ctx, reg.tenantId);
    await ctx.owner.user.update({ where: { id: a.userId }, data: { name } });
    return { ...a, name, client: await signIn(ctx, a.email) };
  };
  const ann = await mk(`Ann ${label}`);
  const bob = await mk(`Bob ${label}`);
  const north = await ctx.owner.territory.create({
    data: { tenantId: reg.tenantId, name: 'North' },
  });
  const south = await ctx.owner.territory.create({
    data: { tenantId: reg.tenantId, name: 'South' },
  });

  let n = 0;
  const lead = (
    assignedMemberId: string | null,
    status: string,
    territoryId: string | null,
    extra: Record<string, unknown> = {},
  ) =>
    ctx.owner.lead.create({
      data: {
        tenantId: reg.tenantId,
        createdById: reg.memberId,
        firstName: `Lead${++n}`,
        lastName: label,
        status: status as never,
        assignedMemberId,
        territoryId,
        ...extra,
      },
    });
  const l1 = await lead(ann.memberId, 'NEW', north.id);
  const l2 = await lead(ann.memberId, 'WON', north.id);
  const l3 = await lead(bob.memberId, 'NEW', south.id);
  const l4 = await lead(null, 'LOST', null);
  const hidden = await lead(bob.memberId, 'QUALIFIED', south.id, { deletedAt: new Date() });

  const day = 86_400_000;
  const visit = (
    leadId: string,
    memberId: string,
    ago: number,
    extra: Record<string, unknown> = {},
  ) =>
    ctx.owner.visit.create({
      data: {
        tenantId: reg.tenantId,
        leadId,
        memberId,
        visitedAt: new Date(Date.now() - ago * day),
        ...extra,
      },
    });
  await visit(l1.id, ann.memberId, 1, { nextFollowUpAt: new Date(Date.now() + 2 * day) });
  await visit(l2.id, ann.memberId, 2);
  await visit(l3.id, bob.memberId, 3, {
    nextFollowUpAt: new Date(Date.now() - 1 * day),
    outcome: 'Call back',
  });
  await visit(l3.id, bob.memberId, 60); // old
  await visit(hidden.id, bob.memberId, 1); // deleted lead: never counted
  return { ...reg, admin, ann, bob, north, south, l1, l3, l4, hidden };
}

describe('company-wide reports (admin)', () => {
  it('counts leads by agent and status, excluding deleted leads', async () => {
    const c = await seedCompany('AgentLeads');
    const res = await c.admin.get(R(c.tenantId, 'agent-leads'));
    expect(res.status).toBe(200);
    expect(res.body.columns.map((x: { key: string }) => x.key)).toEqual([
      'agent',
      'NEW',
      'CONTACTED',
      'QUALIFIED',
      'PROPOSAL',
      'WON',
      'LOST',
      'total',
    ]);
    expect(row(res.body, 'agent', 'Ann AgentLeads')).toMatchObject({ NEW: 1, WON: 1, total: 2 });
    expect(row(res.body, 'agent', 'Bob AgentLeads')).toMatchObject({
      NEW: 1,
      QUALIFIED: 0,
      total: 1,
    });
    expect(row(res.body, 'agent', 'Unassigned')).toMatchObject({ LOST: 1, total: 1 });
  });

  it('counts leads by territory and by status', async () => {
    const c = await seedCompany('Territory');
    const t = await c.admin.get(R(c.tenantId, 'territory-leads'));
    expect(row(t.body, 'territory', 'North')).toMatchObject({ total: 2 });
    expect(row(t.body, 'territory', 'South')).toMatchObject({ total: 1 });
    expect(row(t.body, 'territory', 'No territory')).toMatchObject({ total: 1 });
    const s = await c.admin.get(R(c.tenantId, 'lead-status'));
    expect(row(s.body, 'status', 'New')).toMatchObject({ leads: 2, share: 50 });
    expect(row(s.body, 'status', 'Won')).toMatchObject({ leads: 1, share: 25 });
    expect(row(s.body, 'status', 'Proposal')).toMatchObject({ leads: 0, share: 0 });
  });

  it('summarises visits per agent within a date range', async () => {
    const c = await seedCompany('Visits');
    const iso = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
    const recent = await c.admin.get(R(c.tenantId, 'visits', `?from=${iso(10)}&to=${iso(0)}`));
    expect(row(recent.body, 'agent', 'Ann Visits')).toMatchObject({
      visits: 2,
      leadsVisited: 2,
      followUps: 1,
    });
    // Bob's deleted-lead visit and the 60-day-old visit do not count.
    expect(row(recent.body, 'agent', 'Bob Visits')).toMatchObject({
      visits: 1,
      leadsVisited: 1,
      followUps: 1,
    });
    const all = await c.admin.get(R(c.tenantId, 'visits'));
    expect(row(all.body, 'agent', 'Bob Visits')).toMatchObject({ visits: 2 });
    expect(recent.body.range.from).toBe(`${iso(10)}T00:00:00.000Z`);
  });

  it('filters lead reports by creation date', async () => {
    const c = await seedCompany('Range');
    await ctx.owner.lead.update({
      where: { id: c.l1.id },
      data: { createdAt: new Date('2020-01-15T12:00:00Z') },
    });
    const old = await c.admin.get(R(c.tenantId, 'lead-status', '?from=2020-01-01&to=2020-01-31'));
    expect(row(old.body, 'status', 'New')).toMatchObject({ leads: 1 });
    const now = await c.admin.get(R(c.tenantId, 'lead-status', '?from=2021-01-01'));
    expect(row(now.body, 'status', 'New')).toMatchObject({ leads: 1 });
  });

  it('lists open follow-ups with overdue flags', async () => {
    const c = await seedCompany('FollowUps');
    const res = await c.admin.get(R(c.tenantId, 'follow-ups'));
    expect(res.body.rows).toHaveLength(2);
    expect(res.body.rows[0]).toMatchObject({
      agent: 'Bob FollowUps',
      overdue: true,
      lastOutcome: 'Call back',
    });
    expect(res.body.rows[1]).toMatchObject({ agent: 'Ann FollowUps', overdue: false });
  });

  it('shows HubSpot sync problems with the last error', async () => {
    const c = await seedCompany('SyncRep');
    await ctx.owner.lead.update({ where: { id: c.l1.id }, data: { syncStatus: 'FAILED' } });
    const job = await ctx.owner.syncJob.create({
      data: {
        tenantId: c.tenantId,
        leadId: c.l1.id,
        idempotencyKey: 'k1',
        status: 'FAILED',
        attempts: 3,
        lastErrorCode: 'CONTACT_CONFLICT',
      },
    });
    await ctx.owner.syncLog.create({
      data: {
        tenantId: c.tenantId,
        syncJobId: job.id,
        httpStatus: 409,
        error: 'CONTACT_CONFLICT: Contact already exists',
      },
    });
    const res = await c.admin.get(R(c.tenantId, 'sync'));
    expect(res.body.rows).toHaveLength(1);
    expect(res.body.rows[0]).toMatchObject({
      status: 'Failed',
      attempts: 3,
      errorCode: 'CONTACT_CONFLICT',
      error: 'CONTACT_CONFLICT: Contact already exists',
    });
  });
});

describe('field agents see only their own numbers', () => {
  it('narrows every report to the agent', async () => {
    const c = await seedCompany('Scoped');
    const agents = await c.ann.client.get(R(c.tenantId, 'agent-leads'));
    expect(agents.body.rows.map((r: { agent: string }) => r.agent)).toEqual(['Ann Scoped']);
    expect(agents.body.rows[0]).toMatchObject({ total: 2 });

    const terr = await c.ann.client.get(R(c.tenantId, 'territory-leads'));
    expect(terr.body.rows.map((r: { territory: string }) => r.territory)).toEqual(['North']);

    const status = await c.ann.client.get(R(c.tenantId, 'lead-status'));
    expect(status.body.rows.reduce((n: number, r: { leads: number }) => n + r.leads, 0)).toBe(2);

    const visits = await c.bob.client.get(R(c.tenantId, 'visits'));
    expect(visits.body.rows).toHaveLength(1);
    expect(visits.body.rows[0]).toMatchObject({ agent: 'Bob Scoped' });

    const fu = await c.ann.client.get(R(c.tenantId, 'follow-ups'));
    expect(fu.body.rows).toHaveLength(1);
    expect(fu.body.rows[0].agent).toBe('Ann Scoped');
  });

  it('cannot open the sync report', async () => {
    const c = await seedCompany('NoSync');
    expect((await c.ann.client.get(R(c.tenantId, 'sync'))).status).toBe(403);
  });
});

describe('access and validation', () => {
  it('requires a session and company membership, and rejects unknown reports and bad dates', async () => {
    const a = await seedCompany('AccessA');
    const b = await seedCompany('AccessB');
    expect((await b.admin.get(R(a.tenantId, 'lead-status'))).status).toBe(404);
    expect((await a.admin.get(R(a.tenantId, 'nope'))).status).toBe(404);
    expect((await a.admin.get(R(a.tenantId, 'visits', '?from=2020-13-45'))).status).toBe(400);
    expect(
      (await a.admin.get(R(a.tenantId, 'visits', '?from=2021-02-01&to=2021-01-01'))).status,
    ).toBe(400);
    expect((await a.admin.get(R(a.tenantId, 'lead-status', '?format=xml'))).status).toBe(400);
    const anon = createTestContext();
    try {
      const { default: request } = await import('supertest');
      expect((await request(anon.app).get(`/api/v1${R(a.tenantId, 'lead-status')}`)).status).toBe(
        401,
      );
    } finally {
      await anon.close();
    }
  });

  it('never mixes companies', async () => {
    const a = await seedCompany('MixA');
    const b = await seedCompany('MixB');
    const res = await a.admin.get(R(a.tenantId, 'agent-leads'));
    expect(JSON.stringify(res.body)).not.toContain('MixB');
    expect(row(res.body, 'agent', 'Ann MixB')).toBeUndefined();
    expect(b.tenantId).not.toBe(a.tenantId);
  });
});

describe('CSV export', () => {
  it('downloads a CSV attachment and audits the export', async () => {
    const c = await seedCompany('Csv');
    const res = await c.admin.get(R(c.tenantId, 'lead-status', '?format=csv'));
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toMatch(
      /^attachment; filename="heyagent-lead-status-\d{4}-\d{2}-\d{2}\.csv"$/,
    );
    expect(res.headers['cache-control']).toBe('no-store');
    const text = res.text.replace(/^\uFEFF/, '');
    expect(text.split('\r\n')[0]).toBe('Status,Leads,Share of leads (%)');
    expect(text).toContain('New,2,50');
    const audited = await ctx.owner.auditLog.findFirst({
      where: { tenantId: c.tenantId, action: 'report.exported' },
    });
    expect(audited?.metadata).toMatchObject({ report: 'lead-status', rows: 6 });
    // Plain views are not audited as exports.
    await c.admin.get(R(c.tenantId, 'lead-status'));
    expect(
      await ctx.owner.auditLog.count({
        where: { tenantId: c.tenantId, action: 'report.exported' },
      }),
    ).toBe(1);
  });

  it('exports only what the agent may see', async () => {
    const c = await seedCompany('CsvAgent');
    const res = await c.ann.client.get(R(c.tenantId, 'agent-leads', '?format=csv'));
    expect(res.text).toContain('Ann CsvAgent');
    expect(res.text).not.toContain('Bob CsvAgent');
  });

  it('neutralises spreadsheet formulas and escapes special characters', () => {
    expect(csvCell('=HYPERLINK("http://evil")')).toBe(`"'=HYPERLINK(""http://evil"")"`);
    expect(csvCell('+1 555')).toBe("'+1 555");
    expect(csvCell('-2+3')).toBe("'-2+3");
    expect(csvCell('@cmd')).toBe("'@cmd");
    expect(csvCell(-5)).toBe('-5');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('line\nbreak')).toBe('"line\nbreak"');
    expect(csvCell(null)).toBe('');
    expect(toCsv([{ key: 'a', label: 'A' }], [{ a: '=1' }])).toBe("\uFEFFA\r\n'=1\r\n");
  });
});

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
let agent: Awaited<ReturnType<typeof seedFieldAgent>>;

const lead = (tenantId: string, createdById: string, over: Record<string, unknown> = {}) => ({
  tenantId,
  createdById,
  firstName: 'Lee',
  lastName: 'Lead',
  ...over,
});

beforeAll(async () => {
  ctx = createTestContext();
  a = await registerCompany(ctx, 'Dash A');
  b = await registerCompany(ctx, 'Dash B');
  agent = await seedFieldAgent(ctx, a.tenantId);
  await ctx.owner.territory.create({ data: { tenantId: a.tenantId, name: 'North' } });
  await ctx.owner.lead.createMany({
    data: [
      lead(a.tenantId, a.memberId, { assignedMemberId: agent.memberId, status: 'NEW' }),
      lead(a.tenantId, a.memberId, { status: 'WON', syncStatus: 'FAILED' }),
      lead(a.tenantId, a.memberId, { status: 'NEW', deletedAt: new Date() }),
      lead(b.tenantId, b.memberId),
    ],
  });
});

afterAll(async () => {
  await ctx.close();
});

describe('GET /t/:tenantId/dashboard', () => {
  it('gives a company admin real company-wide figures (soft-deleted leads excluded)', async () => {
    const res = await (await signIn(ctx, a.email)).get(`/t/${a.tenantId}/dashboard`);
    expect(res.status).toBe(200);
    expect(res.body.scope).toBe('company');
    expect(res.body.tenant.name).toBe('Dash A');
    expect(res.body.counts).toMatchObject({ agents: 1, territories: 1, leads: 2 });
    expect(res.body.leadsByStatus).toEqual({ NEW: 1, WON: 1 });
    expect(res.body.hubspot).toEqual({ connected: false, portalId: null, failedSyncs: 1 });
  });

  it("never includes another tenant's data", async () => {
    const res = await (await signIn(ctx, b.email)).get(`/t/${b.tenantId}/dashboard`);
    expect(res.body.counts.leads).toBe(1);
    expect(res.body.counts.territories).toBe(0);
    expect(res.body.counts.agents).toBe(0);
  });

  it('narrows a field agent to their own leads and hides staffing figures', async () => {
    const res = await (await signIn(ctx, agent.email)).get(`/t/${a.tenantId}/dashboard`);
    expect(res.status).toBe(200);
    expect(res.body.scope).toBe('self');
    expect(res.body.counts.leads).toBe(1);
    expect(res.body.counts.agents).toBeNull();
    expect(res.body.counts.territories).toBeNull();
  });

  it('is 404 for a non-member and 401 when signed out', async () => {
    expect((await (await signIn(ctx, b.email)).get(`/t/${a.tenantId}/dashboard`)).status).toBe(404);
    const { browser } = await import('./helpers');
    expect((await browser(ctx.app).get(`/t/${a.tenantId}/dashboard`)).status).toBe(401);
  });
});

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant } from '@hey-agent/database';
import {
  createTestContext,
  registerCompany,
  seedFieldAgent,
  signIn,
  type TestContext,
} from './helpers';

/**
 * Cross-tenant security suite. Everything here must hold for the product to be safe to sell:
 * a user of company A must never read, change or reference company B's data.
 */
let ctx: TestContext;
let a: Awaited<ReturnType<typeof registerCompany>>;
let b: Awaited<ReturnType<typeof registerCompany>>;

beforeAll(async () => {
  ctx = createTestContext();
  a = await registerCompany(ctx, 'Company A');
  b = await registerCompany(ctx, 'Company B');
});
afterAll(async () => {
  await ctx.close();
});

describe('API: tenant access', () => {
  it("returns 404 when user B asks for tenant A's resources, for every method", async () => {
    const clientB = await signIn(ctx, b.email);
    expect((await clientB.get(`/t/${a.tenantId}/onboarding`)).status).toBe(404);
    expect(
      (await clientB.patch(`/t/${a.tenantId}/onboarding`, { step: 'add_agents', done: true }))
        .status,
    ).toBe(404);
  });

  it('lets each admin reach only their own tenant', async () => {
    const clientA = await signIn(ctx, a.email);
    expect((await clientA.get(`/t/${a.tenantId}/onboarding`)).status).toBe(200);
    expect((await clientA.get(`/t/${b.tenantId}/onboarding`)).status).toBe(404);
  });

  it('does not reveal whether a tenant id exists', async () => {
    const clientB = await signIn(ctx, b.email);
    const existing = await clientB.get(`/t/${a.tenantId}/onboarding`);
    const missing = await clientB.get(`/t/${randomUUID()}/onboarding`);
    const malformed = await clientB.get('/t/not-a-uuid/onboarding');
    expect(existing.status).toBe(404);
    expect(existing.body).toEqual(missing.body);
    expect(malformed.status).toBe(404);
  });

  it('rejects unauthenticated access', async () => {
    const res = await (
      await import('./helpers')
    )
      .browser(ctx.app)
      .get(`/t/${a.tenantId}/onboarding`);
    expect(res.status).toBe(401);
  });

  it('cannot switch the session to a tenant the user does not belong to', async () => {
    const clientB = await signIn(ctx, b.email);
    const res = await clientB.post('/me/active-tenant', { tenantId: a.tenantId });
    expect(res.status).toBe(404);
    expect((await clientB.get('/me')).body.activeTenantId).toBe(b.tenantId);
  });

  it('keeps writes inside the tenant: B marking a step never touches A', async () => {
    const clientB = await signIn(ctx, b.email);
    await clientB.patch(`/t/${b.tenantId}/onboarding`, { step: 'add_agents', done: true });
    const clientA = await signIn(ctx, a.email);
    const res = await clientA.get(`/t/${a.tenantId}/onboarding`);
    expect(res.body.steps.find((s: { step: string }) => s.step === 'add_agents').done).toBe(false);
  });
});

describe('API: roles and membership state', () => {
  it('forbids field agents from admin actions', async () => {
    const agent = await seedFieldAgent(ctx, a.tenantId);
    const client = await signIn(ctx, agent.email);
    expect((await client.get(`/t/${a.tenantId}/onboarding`)).status).toBe(403);
    expect(
      (await client.patch(`/t/${a.tenantId}/onboarding`, { step: 'add_agents', done: true }))
        .status,
    ).toBe(403);
  });

  it('treats a deactivated member as a non-member', async () => {
    const agent = await seedFieldAgent(ctx, a.tenantId);
    const client = await signIn(ctx, agent.email);
    await ctx.owner.tenantMember.update({
      where: { id: agent.memberId },
      data: { status: 'DEACTIVATED' },
    });
    expect((await client.get(`/t/${a.tenantId}/onboarding`)).status).toBe(404);
  });

  it('blocks all access to a suspended tenant', async () => {
    const c = await registerCompany(ctx, 'Suspended Co');
    const client = await signIn(ctx, c.email);
    await ctx.owner.tenant.update({ where: { id: c.tenantId }, data: { status: 'SUSPENDED' } });
    const res = await client.get(`/t/${c.tenantId}/onboarding`);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('TENANT_SUSPENDED');
  });

  it('ignores sessions of disabled users', async () => {
    const c = await registerCompany(ctx, 'Disabled User Co');
    const client = await signIn(ctx, c.email);
    await ctx.owner.user.update({ where: { id: c.userId }, data: { status: 'DISABLED' } });
    expect((await client.get('/me')).status).toBe(401);
  });
});

describe('database: row-level security', () => {
  it('connects as a role that cannot bypass RLS', async () => {
    const [role] = await ctx.db.$queryRaw<
      { rolsuper: boolean; rolbypassrls: boolean; current_user: string }[]
    >`
      SELECT rolsuper, rolbypassrls, current_user FROM pg_roles WHERE rolname = current_user`;
    expect(role).toEqual({ rolsuper: false, rolbypassrls: false, current_user: 'heyagent_app' });
  });

  it('shows nothing when no tenant context is set', async () => {
    expect(await ctx.db.tenantMember.count()).toBe(0);
    expect(await ctx.db.tenant.count()).toBe(0);
    expect(await ctx.db.lead.count()).toBe(0);
  });

  it('shows only the active tenant rows inside withTenant', async () => {
    const members = await withTenant(ctx.db, { tenantId: a.tenantId }, (tx) =>
      tx.tenantMember.findMany(),
    );
    expect(members.length).toBeGreaterThan(0);
    expect(members.every((m) => m.tenantId === a.tenantId)).toBe(true);
    const other = await withTenant(ctx.db, { tenantId: a.tenantId }, (tx) =>
      tx.tenant.findUnique({ where: { id: b.tenantId } }),
    );
    expect(other).toBeNull();
  });

  it("cannot update or delete another tenant's rows", async () => {
    const update = await withTenant(ctx.db, { tenantId: a.tenantId }, (tx) =>
      tx.tenant.updateMany({ where: { id: b.tenantId }, data: { name: 'hacked' } }),
    );
    expect(update.count).toBe(0);
    const del = await withTenant(ctx.db, { tenantId: a.tenantId }, (tx) =>
      tx.tenantMember.deleteMany({ where: { tenantId: b.tenantId } }),
    );
    expect(del.count).toBe(0);
    expect((await ctx.owner.tenant.findUniqueOrThrow({ where: { id: b.tenantId } })).name).toBe(
      'Company B',
    );
  });

  it('cannot insert a row into another tenant while acting as tenant A', async () => {
    const user = await ctx.owner.user.create({
      data: { email: `x-${randomUUID()}@example.com`, name: 'X', passwordHash: 'x' },
    });
    await expect(
      withTenant(ctx.db, { tenantId: a.tenantId }, (tx) =>
        tx.tenantMember.create({
          data: { tenantId: b.tenantId, userId: user.id, role: 'FIELD_AGENT' },
        }),
      ),
    ).rejects.toThrow();
  });

  it('does not leak the tenant setting to later queries on a pooled connection', async () => {
    for (let i = 0; i < 20; i++) {
      await withTenant(ctx.db, { tenantId: i % 2 ? a.tenantId : b.tenantId }, (tx) =>
        tx.tenantMember.count(),
      );
      expect(await ctx.db.tenantMember.count()).toBe(0);
    }
  });

  it('keeps concurrent requests for different tenants separate', async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => {
        const tenantId = i % 2 ? a.tenantId : b.tenantId;
        return withTenant(ctx.db, { tenantId }, async (tx) => ({
          tenantId,
          rows: await tx.tenantMember.findMany({ select: { tenantId: true } }),
        }));
      }),
    );
    for (const r of results) expect(r.rows.every((row) => row.tenantId === r.tenantId)).toBe(true);
  });

  it('lets a user list their own memberships without a tenant, and no one else', async () => {
    const { withUser } = await import('@hey-agent/database');
    const mine = await withUser(ctx.db, a.userId, (tx) => tx.tenantMember.findMany());
    expect(mine.map((m) => m.tenantId)).toEqual([a.tenantId]);
  });
});

describe('database: cross-tenant references and append-only tables', () => {
  it("rejects a lead pointing at another tenant's territory (trigger)", async () => {
    const territoryB = await ctx.owner.territory.create({
      data: { tenantId: b.tenantId, name: `T-${randomUUID()}` },
    });
    await expect(
      withTenant(ctx.db, { tenantId: a.tenantId }, (tx) =>
        tx.lead.create({
          data: {
            tenantId: a.tenantId,
            firstName: 'L',
            lastName: 'M',
            createdById: a.memberId,
            territoryId: territoryB.id,
          },
        }),
      ),
    ).rejects.toThrow(/another tenant/);
  });

  it("rejects a lead created by another tenant's member (composite foreign key)", async () => {
    await expect(
      withTenant(ctx.db, { tenantId: a.tenantId }, (tx) =>
        tx.lead.create({
          data: { tenantId: a.tenantId, firstName: 'L', lastName: 'M', createdById: b.memberId },
        }),
      ),
    ).rejects.toThrow();
  });

  it('accepts a lead whose references all belong to the same tenant', async () => {
    const territory = await ctx.owner.territory.create({
      data: { tenantId: a.tenantId, name: `T-${randomUUID()}` },
    });
    const lead = await withTenant(ctx.db, { tenantId: a.tenantId }, (tx) =>
      tx.lead.create({
        data: {
          tenantId: a.tenantId,
          firstName: 'Ok',
          lastName: 'Lead',
          createdById: a.memberId,
          territoryId: territory.id,
          assignedMemberId: a.memberId,
        },
      }),
    );
    expect(lead.tenantId).toBe(a.tenantId);
    // ...and tenant B cannot see it.
    expect(await withTenant(ctx.db, { tenantId: b.tenantId }, (tx) => tx.lead.count())).toBe(0);
  });

  it('allows a HubSpot portal to be ACTIVE for only one tenant', async () => {
    const portalId = BigInt(Date.now());
    await ctx.owner.hubSpotInstallation.create({
      data: { tenantId: a.tenantId, portalId, status: 'ACTIVE' },
    });
    await expect(
      ctx.owner.hubSpotInstallation.create({
        data: { tenantId: b.tenantId, portalId, status: 'ACTIVE' },
      }),
    ).rejects.toThrow();
    // A disconnected row for the same portal does not block a later reconnect.
    await ctx.owner.hubSpotInstallation.updateMany({
      where: { portalId },
      data: { status: 'DISCONNECTED' },
    });
    await expect(
      ctx.owner.hubSpotInstallation.create({
        data: { tenantId: b.tenantId, portalId, status: 'ACTIVE' },
      }),
    ).resolves.toBeTruthy();
  });

  it('keeps the audit log append-only for the application role', async () => {
    await withTenant(ctx.db, { tenantId: a.tenantId }, (tx) =>
      tx.auditLog.createMany({ data: [{ tenantId: a.tenantId, action: 'test.event' }] }),
    );
    await expect(
      withTenant(ctx.db, { tenantId: a.tenantId }, (tx) =>
        tx.auditLog.updateMany({ data: { action: 'tampered' } }),
      ),
    ).rejects.toThrow();
    await expect(
      withTenant(ctx.db, { tenantId: a.tenantId }, (tx) => tx.auditLog.deleteMany({})),
    ).rejects.toThrow();
  });

  it("hides other tenants' audit rows", async () => {
    const rows = await withTenant(ctx.db, { tenantId: a.tenantId }, (tx) => tx.auditLog.findMany());
    expect(rows.every((r) => r.tenantId === a.tenantId)).toBe(true);
  });
});

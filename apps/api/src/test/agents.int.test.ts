import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashToken } from '@hey-agent/auth';
import { withInvitationToken } from '@hey-agent/database';
import {
  browser,
  createTestContext,
  PASSWORD,
  registerCompany,
  seedFieldAgent,
  signIn,
  uniqueEmail,
  type TestContext,
} from './helpers';

let ctx: TestContext;
let a: Awaited<ReturnType<typeof registerCompany>>;
let b: Awaited<ReturnType<typeof registerCompany>>;
let admin: Awaited<ReturnType<typeof signIn>>;

beforeAll(async () => {
  ctx = createTestContext();
  a = await registerCompany(ctx, 'Invite A');
  b = await registerCompany(ctx, 'Invite B');
  admin = await signIn(ctx, a.email);
});
afterAll(async () => {
  await ctx.close();
});

const invite = (email: string, role?: string) =>
  admin.post(`/t/${a.tenantId}/agents/invite`, role ? { email, role } : { email });

describe('inviting', () => {
  it('creates a pending invitation, emails a link and lists it', async () => {
    const email = uniqueEmail('new');
    const res = await invite(email);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ email, role: 'FIELD_AGENT' });
    expect(ctx.email.to(email)).toHaveLength(1);
    expect(ctx.email.to(email)[0]!.text).toContain('/accept-invitation?token=');

    const list = await admin.get(`/t/${a.tenantId}/agents`);
    expect(list.status).toBe(200);
    expect(list.body.invitations.map((i: { email: string }) => i.email)).toContain(email);
    expect(list.body.members.some((m: { email: string }) => m.email === a.email)).toBe(true);
  });

  it('stores only a hash of the token', async () => {
    const email = uniqueEmail('hash');
    await invite(email);
    const token = ctx.email.tokenFor(email);
    const row = await ctx.owner.invitation.findFirstOrThrow({
      where: { tenantId: a.tenantId, email },
    });
    expect(row.tokenHash).toBe(hashToken(token));
    expect(row.tokenHash).not.toContain(token);
  });

  it('rejects someone already on the team and malformed input', async () => {
    expect((await invite(a.email)).status).toBe(409);
    expect((await invite('not-an-email')).status).toBe(400);
    expect((await invite(uniqueEmail(), 'SUPERUSER')).status).toBe(400);
  });

  it('re-inviting replaces the old link', async () => {
    const email = uniqueEmail('again');
    await invite(email);
    const first = ctx.email.tokenFor(email);
    await invite(email);
    const second = ctx.email.tokenFor(email);
    expect(second).not.toBe(first);
    const old = await browser(ctx.app).get(`/auth/invitation?token=${first}`);
    expect(old.status).toBe(400);
    expect((await browser(ctx.app).get(`/auth/invitation?token=${second}`)).status).toBe(200);
    const list = await admin.get(`/t/${a.tenantId}/agents`);
    expect(list.body.invitations.filter((i: { email: string }) => i.email === email)).toHaveLength(
      1,
    );
  });

  it('can resend and revoke; revoked links stop working', async () => {
    const email = uniqueEmail('revoke');
    const created = await invite(email);
    const resend = await admin.post(
      `/t/${a.tenantId}/agents/invitations/${created.body.id}/resend`,
    );
    expect(resend.status).toBe(201);
    const token = ctx.email.tokenFor(email);
    const del = await admin.agent
      .delete(`/api/v1/t/${a.tenantId}/agents/invitations/${resend.body.id}`)
      .set('Origin', 'http://localhost:5173')
      .set('x-heyagent-csrf', '1');
    expect(del.status).toBe(204);
    expect((await browser(ctx.app).get(`/auth/invitation?token=${token}`)).status).toBe(400);
  });
});

describe('permissions and isolation', () => {
  it('forbids field agents from listing or inviting', async () => {
    const agent = await seedFieldAgent(ctx, a.tenantId);
    const client = await signIn(ctx, agent.email);
    expect((await client.get(`/t/${a.tenantId}/agents`)).status).toBe(403);
    expect(
      (await client.post(`/t/${a.tenantId}/agents/invite`, { email: uniqueEmail() })).status,
    ).toBe(403);
  });

  it("gives another company's admin 404, never access", async () => {
    const other = await signIn(ctx, b.email);
    expect((await other.get(`/t/${a.tenantId}/agents`)).status).toBe(404);
    expect(
      (await other.post(`/t/${a.tenantId}/agents/invite`, { email: uniqueEmail() })).status,
    ).toBe(404);
  });

  it("cannot revoke or modify another tenant's invitation or member via own tenant URL", async () => {
    const email = uniqueEmail('victim');
    const created = await invite(email);
    const otherAdmin = await signIn(ctx, b.email);
    const res = await otherAdmin.agent
      .delete(`/api/v1/t/${b.tenantId}/agents/invitations/${created.body.id}`)
      .set('Origin', 'http://localhost:5173')
      .set('x-heyagent-csrf', '1');
    expect(res.status).toBe(404);
    expect(
      (await otherAdmin.patch(`/t/${b.tenantId}/agents/${a.memberId}`, { phone: '+15550001' }))
        .status,
    ).toBe(404);
    expect((await otherAdmin.post(`/t/${b.tenantId}/agents/${a.memberId}/deactivate`)).status).toBe(
      404,
    );
    // still pending for A
    const list = await admin.get(`/t/${a.tenantId}/agents`);
    expect(list.body.invitations.map((i: { email: string }) => i.email)).toContain(email);
  });

  it('exposes only the presented invitation to the token-lookup context', async () => {
    const e1 = uniqueEmail('p1');
    await invite(e1);
    await invite(uniqueEmail('p2'));
    const hash = hashToken(ctx.email.tokenFor(e1));
    const visible = await withInvitationToken(ctx.db, hash, (tx) => tx.invitation.findMany());
    expect(visible).toHaveLength(1);
    expect(visible[0]!.email).toBe(e1);
    const none = await withInvitationToken(ctx.db, hashToken('wrong'), (tx) =>
      tx.invitation.findMany(),
    );
    expect(none).toHaveLength(0);
  });
});

describe('accepting as a new user', () => {
  it('creates a verified account in the inviting company only, and the token is single-use', async () => {
    const email = uniqueEmail('joiner');
    await invite(email);
    const token = ctx.email.tokenFor(email);
    const anon = browser(ctx.app);

    const preview = await anon.get(`/auth/invitation?token=${token}`);
    expect(preview.body).toEqual({
      email,
      companyName: 'Invite A',
      role: 'FIELD_AGENT',
      hasAccount: false,
    });

    const res = await anon.post('/auth/accept-invitation', {
      token,
      name: 'Joe Joiner',
      password: PASSWORD,
    });
    expect(res.status).toBe(201);

    const client = await signIn(ctx, email);
    const me = await client.get('/me');
    expect(me.body.memberships).toHaveLength(1);
    expect(me.body.memberships[0]).toMatchObject({
      role: 'FIELD_AGENT',
      tenant: { id: a.tenantId },
    });

    const again = await anon.post('/auth/accept-invitation', {
      token,
      name: 'Eve',
      password: PASSWORD,
    });
    expect(again.status).toBe(400);
  });

  it('rejects unknown, expired and malformed tokens identically', async () => {
    const email = uniqueEmail('expired');
    await invite(email);
    const token = ctx.email.tokenFor(email);
    await ctx.owner.invitation.updateMany({
      where: { tenantId: a.tenantId, email },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const anon = browser(ctx.app);
    const bodies = await Promise.all(
      [token, randomUUID() + randomUUID(), 'short'].map(async (t) => {
        const r = await anon.get(`/auth/invitation?token=${t}`);
        return { status: r.status, code: r.body.error.code };
      }),
    );
    expect(bodies[0]).toEqual({ status: 400, code: 'INVALID_INVITATION' });
    expect(bodies[1]).toEqual({ status: 400, code: 'INVALID_INVITATION' });
    expect(bodies[2]!.status).toBe(400);
    const accept = await anon.post('/auth/accept-invitation', {
      token,
      name: 'Late',
      password: PASSWORD,
    });
    expect(accept.status).toBe(400);
  });

  it('lets exactly one of two simultaneous accepts win', async () => {
    const email = uniqueEmail('race');
    await invite(email);
    const token = ctx.email.tokenFor(email);
    const results = await Promise.all(
      [1, 2].map(() =>
        browser(ctx.app).post('/auth/accept-invitation', {
          token,
          name: 'Racer',
          password: PASSWORD,
        }),
      ),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    const members = await ctx.owner.tenantMember.count({
      where: { tenantId: a.tenantId, user: { email } },
    });
    expect(members).toBe(1);
  });
});

describe('accepting with an existing account', () => {
  it('refuses the public path, and a signed-in user with a different email', async () => {
    const email = b.email; // B's admin already has an account
    await invite(email);
    const token = ctx.email.tokenFor(email);
    const anon = browser(ctx.app);
    expect((await anon.get(`/auth/invitation?token=${token}`)).body.hasAccount).toBe(true);
    const pub = await anon.post('/auth/accept-invitation', {
      token,
      name: 'X',
      password: PASSWORD,
    });
    expect(pub.status).toBe(409);

    const wrong = await signIn(ctx, a.email);
    const mismatch = await wrong.post('/me/accept-invitation', { token });
    expect(mismatch.status).toBe(403);
    expect(mismatch.body.error.code).toBe('INVITATION_EMAIL_MISMATCH');

    expect((await anon.post('/me/accept-invitation', { token })).status).toBe(401);
  });

  it('adds the membership for the matching signed-in user and switches workspace', async () => {
    const client = await signIn(ctx, b.email);
    const token = ctx.email.tokenFor(b.email);
    const res = await client.post('/me/accept-invitation', { token });
    expect(res.status).toBe(200);
    expect(res.body.activeTenantId).toBe(a.tenantId);
    const me = await client.get('/me');
    expect(me.body.memberships.map((m: { tenant: { id: string } }) => m.tenant.id).sort()).toEqual(
      [a.tenantId, b.tenantId].sort(),
    );
    // Reused token fails.
    expect((await client.post('/me/accept-invitation', { token })).status).toBe(400);
  });
});

describe('managing members', () => {
  it('deactivation cuts off access immediately; reactivation restores it', async () => {
    const agent = await seedFieldAgent(ctx, a.tenantId);
    const client = await signIn(ctx, agent.email);
    expect((await client.get(`/t/${a.tenantId}/dashboard`)).status).toBe(200);

    expect((await admin.post(`/t/${a.tenantId}/agents/${agent.memberId}/deactivate`)).status).toBe(
      204,
    );
    expect((await client.get(`/t/${a.tenantId}/dashboard`)).status).toBe(404);
    const list = await admin.get(`/t/${a.tenantId}/agents`);
    expect(list.body.members.find((m: { id: string }) => m.id === agent.memberId).status).toBe(
      'DEACTIVATED',
    );

    expect((await admin.post(`/t/${a.tenantId}/agents/${agent.memberId}/activate`)).status).toBe(
      204,
    );
    expect((await client.get(`/t/${a.tenantId}/dashboard`)).status).toBe(200);
  });

  it('protects against self-deactivation, losing the last admin, and own role change', async () => {
    const self = await admin.post(`/t/${a.tenantId}/agents/${a.memberId}/deactivate`);
    expect(self.status).toBe(409);
    expect(self.body.error.code).toBe('CANNOT_DEACTIVATE_SELF');
    const demote = await admin.patch(`/t/${a.tenantId}/agents/${a.memberId}`, {
      role: 'FIELD_AGENT',
    });
    expect(demote.body.error.code).toBe('CANNOT_CHANGE_OWN_ROLE');

    // Promote a second admin, then the second admin cannot remove the first... but can the last one?
    const second = await seedFieldAgent(ctx, a.tenantId);
    await admin.patch(`/t/${a.tenantId}/agents/${second.memberId}`, { role: 'COMPANY_ADMIN' });
    const secondClient = await signIn(ctx, second.email);
    expect(
      (await secondClient.post(`/t/${a.tenantId}/agents/${a.memberId}/deactivate`)).status,
    ).toBe(204);
    // `second` is now the only active admin and cannot be removed by anyone.
    await ctx.owner.tenantMember.update({ where: { id: a.memberId }, data: { status: 'ACTIVE' } });
    await ctx.owner.tenantMember.update({
      where: { id: a.memberId },
      data: { role: 'FIELD_AGENT' },
    });
    const last = await secondClient.patch(`/t/${a.tenantId}/agents/${second.memberId}`, {
      role: 'FIELD_AGENT',
    });
    expect(last.status).toBe(409);
    // restore for later tests
    await ctx.owner.tenantMember.update({
      where: { id: a.memberId },
      data: { role: 'COMPANY_ADMIN' },
    });
  });

  it('updates a phone number and rejects an empty or invalid patch', async () => {
    const agent = await seedFieldAgent(ctx, a.tenantId);
    const ok = await admin.patch(`/t/${a.tenantId}/agents/${agent.memberId}`, {
      phone: '+1 555 0100',
    });
    expect(ok.status).toBe(200);
    expect(ok.body.phone).toBe('+1 555 0100');
    expect((await admin.patch(`/t/${a.tenantId}/agents/${agent.memberId}`, {})).status).toBe(400);
    expect(
      (await admin.patch(`/t/${a.tenantId}/agents/${agent.memberId}`, { phone: '<script>' }))
        .status,
    ).toBe(400);
    expect((await admin.patch(`/t/${a.tenantId}/agents/not-a-uuid`, { phone: '+1' })).status).toBe(
      404,
    );
  });

  it('writes audit records for invites and deactivations', async () => {
    const actions = await ctx.owner.auditLog.findMany({
      where: { tenantId: a.tenantId },
      select: { action: true },
    });
    const set = new Set(actions.map((x) => x.action));
    for (const act of [
      'invitation.created',
      'invitation.revoked',
      'invitation.accepted',
      'member.deactivated',
      'member.activated',
    ])
      expect(set.has(act)).toBe(true);
  });
});

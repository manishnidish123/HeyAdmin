import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PASSWORD,
  browser,
  createTestContext,
  registerCompany,
  signIn,
  uniqueEmail,
  type TestContext,
} from './helpers';

let ctx: TestContext;
beforeAll(() => {
  ctx = createTestContext();
});
afterAll(async () => {
  await ctx.close();
});

describe('registration', () => {
  it('creates a tenant, an admin membership and sends a verification email', async () => {
    const email = uniqueEmail('new');
    const res = await browser(ctx.app).post('/auth/register', {
      companyName: 'Northwind Territory Co',
      name: 'Nia North',
      email,
      password: PASSWORD,
    });
    expect(res.status).toBe(202);

    const user = await ctx.owner.user.findUniqueOrThrow({ where: { email } });
    expect(user.passwordHash.startsWith('$argon2id$')).toBe(true);
    expect(user.emailVerifiedAt).toBeNull();
    const member = await ctx.owner.tenantMember.findFirstOrThrow({
      where: { userId: user.id },
      include: { tenant: true },
    });
    expect(member.role).toBe('COMPANY_ADMIN');
    expect(member.tenant.name).toBe('Northwind Territory Co');
    expect(ctx.email.to(email)[0]?.subject).toMatch(/Verify/);
  });

  it('gives the same response for an email that already exists and does not leak it', async () => {
    const existing = await registerCompany(ctx);
    const res = await browser(ctx.app).post('/auth/register', {
      companyName: 'Somebody Else Ltd',
      name: 'Eve',
      email: existing.email,
      password: PASSWORD,
    });
    expect(res.status).toBe(202);
    expect(await ctx.owner.user.count({ where: { email: existing.email } })).toBe(1);
    expect(ctx.email.to(existing.email).some((m) => /already have/.test(m.subject))).toBe(true);
  });

  it('gives each company a unique slug even when names collide', async () => {
    const a = await registerCompany(ctx, 'Same Name Inc');
    const b = await registerCompany(ctx, 'Same Name Inc');
    const [ta, tb] = await Promise.all([
      ctx.owner.tenant.findUniqueOrThrow({ where: { id: a.tenantId } }),
      ctx.owner.tenant.findUniqueOrThrow({ where: { id: b.tenantId } }),
    ]);
    expect(ta.slug).not.toBe(tb.slug);
  });

  it('rejects weak passwords and malformed input', async () => {
    const res = await browser(ctx.app).post('/auth/register', {
      companyName: 'X',
      name: '',
      email: 'not-an-email',
      password: 'short',
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('login and session', () => {
  it('blocks sign-in until the email is verified, but only after the right password', async () => {
    const email = uniqueEmail('unverified');
    await browser(ctx.app).post('/auth/register', {
      companyName: 'Unverified Co',
      name: 'U',
      email,
      password: PASSWORD,
    });

    const wrong = await browser(ctx.app).post('/auth/login', {
      email,
      password: 'totally wrong password',
    });
    expect(wrong.status).toBe(401);
    const right = await browser(ctx.app).post('/auth/login', { email, password: PASSWORD });
    expect(right.status).toBe(403);
    expect(right.body.error.code).toBe('EMAIL_NOT_VERIFIED');
  });

  it('sets an HttpOnly, SameSite=Lax session cookie and stores only its hash', async () => {
    const { email } = await registerCompany(ctx);
    const client = browser(ctx.app);
    const res = await client.post('/auth/login', { email, password: PASSWORD });
    expect(res.status).toBe(200);

    const cookie = (res.headers['set-cookie'] as unknown as string[]).find((c) =>
      c.startsWith('heyagent_sid='),
    )!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    const raw = cookie.split(';')[0]!.split('=')[1]!;
    const sessions = await ctx.owner.session.findMany({ where: { user: { email } } });
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.tokenHash).not.toBe(raw);
    expect(sessions[0]!.tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('returns the user and memberships from /me', async () => {
    const { email, tenantId } = await registerCompany(ctx, 'Me Endpoint Co');
    const client = await signIn(ctx, email);
    const res = await client.get('/me');
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(email);
    expect(res.body.user).not.toHaveProperty('passwordHash');
    expect(res.body.activeTenantId).toBe(tenantId);
    expect(res.body.memberships).toEqual([
      expect.objectContaining({
        role: 'COMPANY_ADMIN',
        tenant: expect.objectContaining({ id: tenantId }),
      }),
    ]);
  });

  it('requires a session for protected routes', async () => {
    expect((await browser(ctx.app).get('/me')).status).toBe(401);
  });

  it('revokes the session on logout', async () => {
    const { email } = await registerCompany(ctx);
    const client = await signIn(ctx, email);
    expect((await client.post('/auth/logout')).status).toBe(204);
    expect((await client.get('/me')).status).toBe(401);
    const sessions = await ctx.owner.session.findMany({ where: { user: { email } } });
    expect(sessions.every((s) => s.revokedAt !== null)).toBe(true);
  });

  it('answers unknown emails and wrong passwords identically', async () => {
    const { email } = await registerCompany(ctx);
    const unknown = await browser(ctx.app).post('/auth/login', {
      email: uniqueEmail('ghost'),
      password: PASSWORD,
    });
    const wrong = await browser(ctx.app).post('/auth/login', {
      email,
      password: 'wrong wrong wrong wrong',
    });
    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(unknown.body).toEqual(wrong.body);
  });

  it('locks the account after repeated failures, even for the right password', async () => {
    const { email } = await registerCompany(ctx);
    for (let i = 0; i < 5; i++) {
      await browser(ctx.app).post('/auth/login', { email, password: `wrong password ${i} xx` });
    }
    const res = await browser(ctx.app).post('/auth/login', { email, password: PASSWORD });
    expect(res.status).toBe(401);
    const user = await ctx.owner.user.findUniqueOrThrow({ where: { email } });
    expect(user.lockedUntil!.getTime()).toBeGreaterThan(Date.now());
  });

  it('never accepts a client-chosen session id (session fixation)', async () => {
    const { email } = await registerCompany(ctx);
    const client = browser(ctx.app);
    const res = await client.agent
      .post('/api/v1/auth/login')
      .set('Origin', 'http://localhost:5173')
      .set('x-heyagent-csrf', '1')
      .set('Cookie', 'heyagent_sid=attacker-chosen-value')
      .send({ email, password: PASSWORD });
    expect(res.status).toBe(200);
    const cookie = (res.headers['set-cookie'] as unknown as string[]).find((c) =>
      c.startsWith('heyagent_sid='),
    )!;
    expect(cookie).not.toContain('attacker-chosen-value');
    // The planted value authenticates nobody.
    const probe = await browser(ctx.app)
      .agent.get('/api/v1/me')
      .set('Cookie', 'heyagent_sid=attacker-chosen-value');
    expect(probe.status).toBe(401);
  });
});

describe('password reset', () => {
  it('does not reveal whether an email exists', async () => {
    const before = ctx.email.sent.length;
    const res = await browser(ctx.app).post('/auth/forgot-password', {
      email: uniqueEmail('nobody'),
    });
    expect(res.status).toBe(202);
    expect(ctx.email.sent.length).toBe(before);
  });

  it('resets the password, signs out every session and makes the link single-use', async () => {
    const { email } = await registerCompany(ctx);
    const signedIn = await signIn(ctx, email);

    expect((await browser(ctx.app).post('/auth/forgot-password', { email })).status).toBe(202);
    const token = ctx.email.tokenFor(email);
    const newPassword = 'a brand new passphrase 42';
    expect(
      (await browser(ctx.app).post('/auth/reset-password', { token, password: newPassword }))
        .status,
    ).toBe(200);

    expect((await signedIn.get('/me')).status).toBe(401); // old session revoked
    expect((await browser(ctx.app).post('/auth/login', { email, password: PASSWORD })).status).toBe(
      401,
    );
    expect(
      (await browser(ctx.app).post('/auth/login', { email, password: newPassword })).status,
    ).toBe(200);

    const reuse = await browser(ctx.app).post('/auth/reset-password', {
      token,
      password: 'another passphrase 43',
    });
    expect(reuse.status).toBe(400);
    expect(reuse.body.error.code).toBe('INVALID_TOKEN');
  });

  it('rejects unknown and expired tokens', async () => {
    const bogus = await browser(ctx.app).post('/auth/verify-email', { token: 'x'.repeat(43) });
    expect(bogus.status).toBe(400);

    const { email } = await registerCompany(ctx);
    await browser(ctx.app).post('/auth/forgot-password', { email });
    const token = ctx.email.tokenFor(email);
    await ctx.owner.userToken.updateMany({
      where: { user: { email }, type: 'PASSWORD_RESET' },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const res = await browser(ctx.app).post('/auth/reset-password', {
      token,
      password: 'yet another passphrase 44',
    });
    expect(res.status).toBe(400);
  });
});

describe('request protection', () => {
  it('rejects unsafe requests without the CSRF header or from a foreign origin', async () => {
    const noHeader = await browser(ctx.app)
      .agent.post('/api/v1/auth/login')
      .set('Origin', 'http://localhost:5173')
      .send({ email: 'a@example.com', password: 'x' });
    expect(noHeader.status).toBe(403);
    expect(noHeader.body.error.code).toBe('CSRF_HEADER');

    const foreign = await browser(ctx.app)
      .agent.post('/api/v1/auth/login')
      .set('Origin', 'https://evil.example')
      .set('x-heyagent-csrf', '1')
      .send({ email: 'a@example.com', password: 'x' });
    expect(foreign.status).toBe(403);
    expect(foreign.body.error.code).toBe('CSRF_ORIGIN');

    const noOrigin = await browser(ctx.app)
      .agent.post('/api/v1/auth/login')
      .set('x-heyagent-csrf', '1')
      .send({ email: 'a@example.com', password: 'x' });
    expect(noOrigin.status).toBe(403);
  });

  it('rate-limits auth endpoints per IP', async () => {
    const limited = createTestContext({ windowMs: 60_000, limit: 3 });
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 5; i++) {
        statuses.push(
          (
            await browser(limited.app).post('/auth/login', {
              email: uniqueEmail('rl'),
              password: 'x',
            })
          ).status,
        );
      }
      expect(statuses.slice(0, 3)).toEqual([401, 401, 401]);
      expect(statuses.slice(3)).toEqual([429, 429]);
    } finally {
      await limited.close();
    }
  });

  it('never leaks internals on unexpected errors and sends security headers', async () => {
    const res = await browser(ctx.app).get('/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
});

import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestContext, ORIGIN, registerCompany, signIn, type TestContext } from './helpers';

/** Hardening checks that mirror docs/PENTEST-CHECKLIST.md. Each test names the checklist item. */
let ctx: TestContext;
let limited: TestContext;
let a: Awaited<ReturnType<typeof registerCompany>>;
let b: Awaited<ReturnType<typeof registerCompany>>;

const TENANT_GET_PATHS = [
  'onboarding',
  'dashboard',
  'agents',
  'territories',
  'leads',
  'visits',
  'follow-ups',
  'hubspot',
  'reports/lead-status',
];

beforeAll(async () => {
  ctx = createTestContext();
  // Tight limits so the rate-limit tests are quick.
  limited = createTestContext(undefined, undefined, undefined, undefined, {
    rateLimits: { api: 5, hubspot: 3, windowMs: 60_000 },
  });
  a = await registerCompany(ctx, 'Sec A');
  b = await registerCompany(ctx, 'Sec B');
});
afterAll(async () => {
  await Promise.all([ctx.close(), limited.close()]);
});

describe('response headers (checklist 1.x)', () => {
  it('sends strict security headers and never caches API responses', async () => {
    const res = await request(ctx.app).get('/api/v1/me');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['strict-transport-security']).toMatch(/max-age=\d{8,}/);
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('answers unknown routes with a bare JSON 404 and no framework details', async () => {
    const res = await request(ctx.app).get('/api/v1/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: { code: 'NOT_FOUND', message: 'Not found' } });
  });

  it('sets no permissive CORS headers, even for a hostile Origin', async () => {
    const res = await request(ctx.app).get('/api/v1/me').set('Origin', 'https://evil.example');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    const preflight = await request(ctx.app)
      .options('/api/v1/auth/login')
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'POST');
    expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('request IDs (checklist 9.x)', () => {
  it('returns a generated ID and keeps a well-formed caller ID', async () => {
    const generated = await request(ctx.app).get('/healthz');
    expect(generated.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    const kept = await request(ctx.app).get('/healthz').set('x-request-id', 'trace-abc12345');
    expect(kept.headers['x-request-id']).toBe('trace-abc12345');
  });

  it('replaces a caller ID that could forge log lines', async () => {
    const res = await request(ctx.app).get('/healthz').set('x-request-id', 'abc\\n{"level":50}');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('authentication required (checklist 2.x)', () => {
  it.each(TENANT_GET_PATHS)('GET /t/:id/%s is 401 without a session', async (path) => {
    const res = await request(ctx.app).get(`/api/v1/t/${a.tenantId}/${path}`);
    expect(res.status).toBe(401);
  });

  it('rejects a forged or unknown session cookie', async () => {
    const res = await request(ctx.app)
      .get('/api/v1/me')
      .set('Cookie', ['heyagent_sid=' + 'x'.repeat(43)]);
    expect(res.status).toBe(401);
  });

  it('session cookies are HttpOnly and SameSite=Lax', async () => {
    const client = await signIn(ctx, a.email);
    const res = await client.get('/me');
    expect(res.status).toBe(200);
    // Re-login to capture Set-Cookie.
    const login = await request(ctx.app)
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .set('x-heyagent-csrf', '1')
      .send({ email: a.email, password: 'correct horse battery staple' });
    const cookie = String(login.headers['set-cookie']);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
  });
});

describe('tenant isolation sweep (checklist 3.x)', () => {
  it.each(TENANT_GET_PATHS)("user B gets 404 for tenant A's %s", async (path) => {
    const clientB = await signIn(ctx, b.email);
    const res = await clientB.get(`/t/${a.tenantId}/${path}`);
    expect(res.status).toBe(404);
  });

  it('treats a random or malformed tenant ID the same way (no probing)', async () => {
    const clientB = await signIn(ctx, b.email);
    expect((await clientB.get(`/t/${randomUUID()}/leads`)).status).toBe(404);
    expect((await clientB.get(`/t/not-a-uuid/leads`)).status).toBe(404);
    expect((await clientB.get(`/t/${a.tenantId}'%20OR%201=1--/leads`)).status).toBe(404);
  });
});

describe('CSRF (checklist 4.x)', () => {
  const login = { email: 'nobody@example.com', password: 'x'.repeat(12) };
  it('rejects unsafe requests without an Origin, from another Origin, or without the header', async () => {
    const noOrigin = await request(ctx.app)
      .post('/api/v1/auth/login')
      .set('x-heyagent-csrf', '1')
      .send(login);
    const wrongOrigin = await request(ctx.app)
      .post('/api/v1/auth/login')
      .set('Origin', 'https://evil.example')
      .set('x-heyagent-csrf', '1')
      .send(login);
    const noHeader = await request(ctx.app)
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .send(login);
    expect([noOrigin.status, wrongOrigin.status, noHeader.status]).toEqual([403, 403, 403]);
  });
});

describe('input handling (checklist 5.x)', () => {
  it('rejects oversized bodies without crashing', async () => {
    const res = await request(ctx.app)
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .set('x-heyagent-csrf', '1')
      .send({ email: 'a@example.com', password: 'p'.repeat(200_000) });
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('BAD_REQUEST');
  });

  it('answers malformed JSON with 400 and no stack trace', async () => {
    const res = await request(ctx.app)
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .set('x-heyagent-csrf', '1')
      .set('Content-Type', 'application/json')
      .send('{"email": ');
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toMatch(/at .*\(|node_modules|SyntaxError/);
  });

  it('is not tripped by prototype-pollution or injection-looking payloads', async () => {
    const res = await request(ctx.app)
      .post('/api/v1/auth/register')
      .set('Origin', ORIGIN)
      .set('x-heyagent-csrf', '1')
      .set('Content-Type', 'application/json')
      .send(
        '{"__proto__":{"isPlatformAdmin":true},"companyName":"x\'; DROP TABLE users;--","name":"n","email":"bad","password":"short"}',
      );
    expect(res.status).toBe(400);
    expect(({} as Record<string, unknown>).isPlatformAdmin).toBeUndefined();
  });

  it('never returns 500 for odd paths', async () => {
    for (const path of ['/api/v1/%00', '/api/v1/t/%E0%A4%A/leads', '/api/v1/../../etc/passwd']) {
      const res = await request(ctx.app).get(path);
      expect(res.status).toBeLessThan(500);
    }
  });
});

describe('rate limiting (checklist 6.x)', () => {
  it('throttles the cookie API per IP', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) codes.push((await request(limited.app).get('/api/v1/me')).status);
    expect(codes.slice(0, 5).every((c) => c === 401)).toBe(true);
    expect(codes.slice(5)).toEqual([429, 429]);
  });

  it('throttles signed HubSpot endpoints separately, and health checks are never throttled', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 5; i++)
      codes.push((await request(limited.app).post('/api/v1/hubspot/webhooks').send([])).status);
    expect(codes.slice(3)).toEqual([429, 429]);
    // Under the limit the request reaches the handler (which rejects the unsigned body itself).
    expect(codes.slice(0, 3).every((c) => c !== 429 && c !== 200)).toBe(true);
    for (let i = 0; i < 10; i++)
      expect((await request(limited.app).get('/healthz')).status).toBe(200);
  });
});

describe('signed endpoints (checklist 7.x)', () => {
  it.each(['/api/v1/hubspot/webhooks', '/api/v1/hubspot/extension/card'])(
    '%s rejects unsigned requests and ignores cookies',
    async (path) => {
      const client = await signIn(ctx, a.email);
      const cookie = client.agent.jar.getCookies({
        domain: '127.0.0.1',
        path: '/',
        script: false,
        secure: false,
      });
      expect(cookie.length).toBeGreaterThan(0);
      const res = await client.agent.post(path).send({});
      expect([400, 401, 403, 404, 503]).toContain(res.status);
      expect(res.status).not.toBe(200);
    },
  );
});

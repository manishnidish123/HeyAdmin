import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashToken, TokenCipher } from '@hey-agent/auth';
import { withPortal } from '@hey-agent/database';
import {
  ConnectionRevokedError,
  NotConnectedError,
  createTokenManager,
  credentialAad,
} from '@hey-agent/hubspot-client';
import { reissueClaimToken } from '../modules/hubspot/hubspot.service';
import { FakeHubSpot } from './fake-hubspot';
import {
  browser,
  createTestContext,
  registerCompany,
  seedFieldAgent,
  signIn,
  TEST_ENCRYPTION_KEY,
  type TestContext,
} from './helpers';

type Client = Awaited<ReturnType<typeof signIn>>;
const fake = new FakeHubSpot();
let ctx: TestContext;
let portalSeq = 5_000_000 + Math.floor(Math.random() * 1_000_000);
const nextPortal = () => ++portalSeq;

const WEB = 'http://localhost:5173/app/hubspot';
const CALLBACK = '/api/v1/hubspot/oauth/callback';
const HS = (tenantId: string) => `/t/${tenantId}/hubspot`;

beforeAll(async () => {
  await fake.start();
  ctx = createTestContext(undefined, fake.baseUrl);
});
afterAll(async () => {
  await ctx.close();
  await fake.stop();
});

async function company(name: string) {
  const reg = await registerCompany(ctx, name);
  return { ...reg, client: await signIn(ctx, reg.email) };
}
type Company = Awaited<ReturnType<typeof company>>;

const callback = (client: Client, query: Record<string, string>) =>
  client.agent.get(CALLBACK).query(query).redirects(0);
const locationOf = (res: { headers: Record<string, unknown> }) => String(res.headers.location);

async function begin(c: Company) {
  const res = await c.client.post(`${HS(c.tenantId)}/connect`);
  expect(res.status).toBe(200);
  const url = new URL(res.body.url);
  return { url, state: url.searchParams.get('state')! };
}
/** Full happy-path connection of `c` to `portal`. */
async function connect(c: Company, portal = nextPortal()) {
  const { state } = await begin(c);
  const res = await callback(c.client, { code: fake.issueCode(portal), state });
  expect(locationOf(res)).toBe(`${WEB}?status=connected`);
  return portal;
}
const installationOf = (tenantId: string) =>
  ctx.owner.hubSpotInstallation.findFirst({
    where: { tenantId },
    orderBy: { installedAt: 'desc' },
  });
const credentialOf = (installationId: string) =>
  ctx.owner.oAuthCredential.findUniqueOrThrow({ where: { installationId } });
const cipher = () => ctx.deps.hubspot!.cipher;

describe('starting a connection', () => {
  it('gives admins an authorise URL with our client, redirect URI, scopes and a hashed state', async () => {
    const c = await company('HS Start');
    const { url, state } = await begin(c);
    expect(url.origin).toBe('https://app.hubspot.com');
    expect(url.pathname).toBe('/oauth/authorize');
    expect(url.searchParams.get('client_id')).toBe('test-client-id');
    expect(url.searchParams.get('redirect_uri')).toBe(`https://api.test.example${CALLBACK}`);
    expect(url.searchParams.get('scope')).toBe(
      'oauth crm.objects.contacts.read crm.objects.contacts.write crm.schemas.contacts.read crm.schemas.contacts.write',
    );
    const row = await ctx.owner.oAuthState.findFirstOrThrow({ where: { tenantId: c.tenantId } });
    expect(row.stateHash).toBe(hashToken(state));
    expect(row.stateHash).not.toBe(state);
    expect(row.userId).toBe(c.userId);
    expect(row.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('is admin-only, and 404 for other companies', async () => {
    const c = await company('HS Perm');
    const agent = await seedFieldAgent(ctx, c.tenantId);
    const agentClient = await signIn(ctx, agent.email);
    expect((await agentClient.post(`${HS(c.tenantId)}/connect`)).status).toBe(403);
    expect((await agentClient.get(HS(c.tenantId))).status).toBe(403);
    expect((await browser(ctx.app).post(`${HS(c.tenantId)}/connect`)).status).toBe(401);
    const other = await company('HS Other');
    expect((await other.client.post(`${HS(c.tenantId)}/connect`)).status).toBe(404);
    expect((await other.client.get(HS(c.tenantId))).status).toBe(404);
  });

  it('returns 503 when HubSpot is not configured', async () => {
    const bare = createTestContext();
    try {
      const reg = await registerCompany(bare, 'HS Bare');
      const client = await signIn(bare, reg.email);
      const res = await client.post(`${HS(reg.tenantId)}/connect`);
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('HUBSPOT_NOT_CONFIGURED');
      expect((await client.get(HS(reg.tenantId))).body).toMatchObject({ configured: false });
    } finally {
      await bare.close();
    }
  });

  it('refuses to start when already connected', async () => {
    const c = await company('HS Twice');
    await connect(c);
    const res = await c.client.post(`${HS(c.tenantId)}/connect`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ALREADY_CONNECTED');
  });
});

describe('callback started from Hey! Agent (flow A)', () => {
  it('stores an installation with encrypted tokens and never exposes them', async () => {
    const c = await company('HS Happy');
    const portal = await connect(c);
    const inst = (await installationOf(c.tenantId))!;
    expect(inst).toMatchObject({
      status: 'ACTIVE',
      portalId: BigInt(portal),
      connectedById: c.userId,
    });
    expect(inst.scopes).toContain('crm.objects.contacts.write');

    const cred = await credentialOf(inst.id);
    const accessToken = fake.currentAccessToken(portal)!;
    const refreshToken = fake.refreshTokenFor(portal)!;
    for (const blob of [cred.accessTokenEnc, cred.refreshTokenEnc, cred.dataKeyWrapped]) {
      const text = Buffer.from(blob).toString('latin1');
      expect(text).not.toContain(accessToken);
      expect(text).not.toContain(refreshToken);
    }
    expect(cipher().openTokens(cred, credentialAad(inst.id))).toEqual({
      accessToken,
      refreshToken,
    });
    expect(cred.accessExpiresAt.getTime()).toBeGreaterThan(Date.now() + 25 * 60_000);

    const status = await c.client.get(HS(c.tenantId));
    expect(status.body).toMatchObject({
      configured: true,
      connected: true,
      installation: { status: 'ACTIVE', portalId: String(portal) },
    });
    const everything = JSON.stringify(status.body);
    expect(everything).not.toContain(accessToken);
    expect(everything).not.toContain(refreshToken);

    const audited = await ctx.owner.auditLog.findFirst({
      where: { tenantId: c.tenantId, action: 'hubspot.connected' },
    });
    expect(audited?.metadata).toMatchObject({ portalId: portal });
    expect(JSON.stringify(audited?.metadata)).not.toContain(accessToken);
  });

  it('allows each state exactly once and rejects unknown or expired ones', async () => {
    const c = await company('HS State');
    const { state } = await begin(c);
    expect(
      locationOf(await callback(c.client, { code: fake.issueCode(nextPortal()), state })),
    ).toBe(`${WEB}?status=connected`);
    const replay = await callback(c.client, { code: fake.issueCode(nextPortal()), state });
    expect(locationOf(replay)).toBe(`${WEB}?error=invalid_state`);

    const d = await company('HS State2');
    const second = await begin(d);
    await ctx.owner.oAuthState.updateMany({
      where: { tenantId: d.tenantId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(
      locationOf(
        await callback(d.client, { code: fake.issueCode(nextPortal()), state: second.state }),
      ),
    ).toBe(`${WEB}?error=invalid_state`);
    expect(
      locationOf(await callback(d.client, { code: fake.issueCode(nextPortal()), state: 'nope' })),
    ).toBe(`${WEB}?error=invalid_state`);
    expect(await installationOf(d.tenantId)).toBeNull();
  });

  it("rejects a state minted by someone else's session (login CSRF) without consuming it", async () => {
    const victim = await company('HS Victim');
    const attacker = await company('HS Attacker');
    const { state } = await begin(attacker);
    const res = await callback(victim.client, { code: fake.issueCode(nextPortal()), state });
    expect(locationOf(res)).toBe(`${WEB}?error=invalid_state`);
    expect(await installationOf(victim.tenantId)).toBeNull();
    expect(await installationOf(attacker.tenantId)).toBeNull();
    const row = await ctx.owner.oAuthState.findFirstOrThrow({
      where: { stateHash: hashToken(state) },
    });
    expect(row.consumedAt).toBeNull();
  });

  it('requires a session, and an admin at callback time', async () => {
    const c = await company('HS Session');
    const { state } = await begin(c);
    const anon = browser(ctx.app);
    expect(locationOf(await callback(anon, { code: fake.issueCode(nextPortal()), state }))).toBe(
      `${WEB}?error=session_required`,
    );
    await ctx.owner.tenantMember.update({
      where: { id: c.memberId },
      data: { role: 'FIELD_AGENT' },
    });
    expect(
      locationOf(await callback(c.client, { code: fake.issueCode(nextPortal()), state })),
    ).toBe(`${WEB}?error=not_admin`);
    expect(await installationOf(c.tenantId)).toBeNull();
  });

  it('handles HubSpot errors: denied consent, bad code, outage, missing scopes', async () => {
    const c = await company('HS Errors');
    expect(locationOf(await callback(c.client, { error: 'access_denied' }))).toBe(
      `${WEB}?error=access_denied`,
    );
    expect(locationOf(await callback(c.client, {}))).toBe(`${WEB}?error=invalid_request`);

    let { state } = await begin(c);
    expect(locationOf(await callback(c.client, { code: 'bogus', state }))).toBe(
      `${WEB}?error=exchange_failed`,
    );

    ({ state } = await begin(c));
    fake.failNext('token', 503);
    expect(
      locationOf(await callback(c.client, { code: fake.issueCode(nextPortal()), state })),
    ).toBe(`${WEB}?error=exchange_failed`);

    ({ state } = await begin(c));
    const limited = fake.issueCode(nextPortal(), ['oauth', 'crm.objects.contacts.read']);
    expect(locationOf(await callback(c.client, { code: limited, state }))).toBe(
      `${WEB}?error=missing_scopes`,
    );
    expect(await installationOf(c.tenantId)).toBeNull();
  });

  it('never gives one HubSpot account to two companies', async () => {
    const a = await company('HS Owner');
    const b = await company('HS Thief');
    const portal = await connect(a);
    const before = await credentialOf((await installationOf(a.tenantId))!.id);
    const { state } = await begin(b);
    const res = await callback(b.client, { code: fake.issueCode(portal), state });
    expect(locationOf(res)).toBe(`${WEB}?error=portal_in_use`);
    expect(await installationOf(b.tenantId)).toBeNull();
    const after = await credentialOf((await installationOf(a.tenantId))!.id);
    expect(Buffer.from(after.accessTokenEnc).equals(before.accessTokenEnc)).toBe(true);
  });

  it('refuses a second portal for a company that is already connected', async () => {
    const c = await company('HS Single');
    const { state } = await begin(c); // minted while not connected
    await connect(c);
    const res = await callback(c.client, { code: fake.issueCode(nextPortal()), state });
    expect(locationOf(res)).toBe(`${WEB}?error=already_connected`);
    expect(await ctx.owner.hubSpotInstallation.count({ where: { tenantId: c.tenantId } })).toBe(1);
  });

  it('keeps two companies and two portals completely separate', async () => {
    const a = await company('HS Two A');
    const b = await company('HS Two B');
    const pa = await connect(a);
    const pb = await connect(b);
    const ia = (await installationOf(a.tenantId))!;
    const ib = (await installationOf(b.tenantId))!;
    expect(ia.portalId).toBe(BigInt(pa));
    expect(ib.portalId).toBe(BigInt(pb));
    const ca = await credentialOf(ia.id);
    const cb = await credentialOf(ib.id);
    expect(cipher().openTokens(ca, credentialAad(ia.id)).accessToken).toBe(
      fake.currentAccessToken(pa),
    );
    expect(cipher().openTokens(cb, credentialAad(ib.id)).accessToken).toBe(
      fake.currentAccessToken(pb),
    );
    // A ciphertext moved onto the other tenant's row is useless.
    expect(() => cipher().openTokens(ca, credentialAad(ib.id))).toThrow();
    // Each company's token manager resolves only its own portal.
    const tokens = ctx.deps.hubspot!.tokens;
    expect((await tokens.getAccessToken(a.tenantId)).portalId).toBe(BigInt(pa));
    expect((await tokens.getAccessToken(b.tenantId)).portalId).toBe(BigInt(pb));
    // The API shows each admin only their own installation.
    expect((await a.client.get(HS(a.tenantId))).body.installation.portalId).toBe(String(pa));
    expect((await a.client.get(HS(b.tenantId))).status).toBe(404);
  });
});

describe('installs started from HubSpot (flow B)', () => {
  const RETURN = 'https://app.hubspot.com/oauth/finalize?x=1';

  it('parks the credentials and returns to HubSpot (Marketplace install)', async () => {
    const portal = nextPortal();
    const res = await callback(browser(ctx.app), {
      code: fake.issueCode(portal),
      returnUrl: RETURN,
      step: 'finalize',
    });
    expect(res.status).toBe(302);
    expect(locationOf(res)).toBe(RETURN);
    const pending = await ctx.owner.pendingInstallation.findFirstOrThrow({
      where: { portalId: BigInt(portal) },
    });
    expect(Buffer.from(pending.accessTokenEnc).toString('latin1')).not.toContain(
      fake.currentAccessToken(portal)!,
    );
    expect(await ctx.owner.hubSpotInstallation.count({ where: { portalId: BigInt(portal) } })).toBe(
      0,
    );
    expect(res.headers['content-security-policy']).toContain('frame-ancestors');
    expect(res.headers['content-security-policy']).toContain('hubspot.com');
    expect(res.headers['x-frame-options']).toBeUndefined();
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
  });

  it.each([
    'https://evil.example/steal',
    'http://app.hubspot.com/x',
    'https://hubspot.com.evil.example/x',
    'https://evilhubspot.com/x',
    'https://user:pw@app.hubspot.com/x',
    'javascript:alert(1)',
    '//app.hubspot.com/x',
  ])('refuses to redirect to %s and keeps the code unspent', async (returnUrl) => {
    const code = fake.issueCode(nextPortal());
    const before = fake.codeExchanges;
    const res = await callback(browser(ctx.app), { code, returnUrl });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_RETURN_URL');
    expect(res.headers.location).toBeUndefined();
    expect(fake.codeExchanges).toBe(before);
  });

  it('lets the browser that installed claim it via the URL fragment, once', async () => {
    const c = await company('HS Claim');
    const portal = nextPortal();
    const res = await callback(browser(ctx.app), { code: fake.issueCode(portal) });
    const next = new URL(locationOf(res));
    expect(`${next.origin}${next.pathname}`).toBe(WEB);
    expect(next.searchParams.get('status')).toBe('pending');
    const token = new URLSearchParams(next.hash.slice(1)).get('claim')!;
    expect(token.length).toBeGreaterThan(30);

    const claimed = await c.client.post(`${HS(c.tenantId)}/claim`, { token });
    expect(claimed.status).toBe(200);
    const inst = (await installationOf(c.tenantId))!;
    expect(inst).toMatchObject({
      status: 'ACTIVE',
      portalId: BigInt(portal),
      connectedById: c.userId,
    });
    expect(
      cipher().openTokens(await credentialOf(inst.id), credentialAad(inst.id)).accessToken,
    ).toBe(fake.currentAccessToken(portal));
    expect(await ctx.owner.pendingInstallation.count({ where: { portalId: BigInt(portal) } })).toBe(
      0,
    );
    const again = await c.client.post(`${HS(c.tenantId)}/claim`, { token });
    expect(again.status).toBe(400);
    expect(again.body.error.code).toBe('INVALID_CLAIM');
  });

  it('only admins can claim; bad and expired tokens fail alike', async () => {
    const c = await company('HS Claim Perm');
    const agent = await seedFieldAgent(ctx, c.tenantId);
    const agentClient = await signIn(ctx, agent.email);
    const portal = nextPortal();
    await callback(browser(ctx.app), { code: fake.issueCode(portal) });
    const token = (await reissueClaimToken(ctx.deps, BigInt(portal)))!;
    expect((await agentClient.post(`${HS(c.tenantId)}/claim`, { token })).status).toBe(403);
    const unknown = await c.client.post(`${HS(c.tenantId)}/claim`, {
      token: randomBytes(32).toString('base64url'),
    });
    expect(unknown.body.error.code).toBe('INVALID_CLAIM');
    await ctx.owner.pendingInstallation.updateMany({
      where: { portalId: BigInt(portal) },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const expired = await c.client.post(`${HS(c.tenantId)}/claim`, { token });
    expect(expired.body.error.code).toBe('INVALID_CLAIM');
    expect((await c.client.post(`${HS(c.tenantId)}/claim`, { token: 'short' })).status).toBe(400);
  });

  it('rolls back, keeping the pending install, when the claim conflicts', async () => {
    const owner = await company('HS Claim Owner');
    const rival = await company('HS Claim Rival');
    const portal = await connect(owner);
    await connect(rival);

    // The rival already has a portal, so claiming a second one is refused.
    const other = nextPortal();
    await callback(browser(ctx.app), { code: fake.issueCode(other) });
    const tokenOther = (await reissueClaimToken(ctx.deps, BigInt(other)))!;
    const busy = await rival.client.post(`${HS(rival.tenantId)}/claim`, { token: tokenOther });
    expect(busy.status).toBe(409);
    expect(busy.body.error.code).toBe('ALREADY_CONNECTED');
    expect(await ctx.owner.pendingInstallation.count({ where: { portalId: BigInt(other) } })).toBe(
      1,
    );

    // A pending install for a portal that is ACTIVE elsewhere cannot be claimed.
    await ctx.owner.pendingInstallation.update({
      where: { claimTokenHash: hashToken(tokenOther) },
      data: { portalId: BigInt(portal) },
    });
    const free = await company('HS Claim Free');
    const taken = await free.client.post(`${HS(free.tenantId)}/claim`, { token: tokenOther });
    expect(taken.status).toBe(409);
    expect(taken.body.error.code).toBe('PORTAL_IN_USE');
    expect(await installationOf(free.tenantId)).toBeNull();
    expect(await ctx.owner.pendingInstallation.count({ where: { portalId: BigInt(portal) } })).toBe(
      1,
    );
  });

  it('re-authorising an installed portal updates it in place instead of parking it', async () => {
    const c = await company('HS Reauth');
    const portal = await connect(c);
    const inst = (await installationOf(c.tenantId))!;
    const before = fake.currentAccessToken(portal);
    const res = await callback(browser(ctx.app), {
      code: fake.issueCode(portal),
      returnUrl: RETURN,
    });
    expect(locationOf(res)).toBe(RETURN);
    expect(await ctx.owner.pendingInstallation.count({ where: { portalId: BigInt(portal) } })).toBe(
      0,
    );
    const now = fake.currentAccessToken(portal);
    expect(now).not.toBe(before);
    expect(
      cipher().openTokens(await credentialOf(inst.id), credentialAad(inst.id)).accessToken,
    ).toBe(now);
    expect(await ctx.owner.hubSpotInstallation.count({ where: { tenantId: c.tenantId } })).toBe(1);
  });

  it('keeps one pending install per portal and can reissue a claim token', async () => {
    const portal = nextPortal();
    const anon = browser(ctx.app);
    await callback(anon, { code: fake.issueCode(portal), returnUrl: RETURN });
    await callback(anon, { code: fake.issueCode(portal), returnUrl: RETURN });
    expect(await ctx.owner.pendingInstallation.count({ where: { portalId: BigInt(portal) } })).toBe(
      1,
    );
    const first = (await reissueClaimToken(ctx.deps, BigInt(portal)))!;
    const second = (await reissueClaimToken(ctx.deps, BigInt(portal)))!;
    expect(second).not.toBe(first);
    const c = await company('HS Reissue');
    expect((await c.client.post(`${HS(c.tenantId)}/claim`, { token: first })).status).toBe(400);
    expect((await c.client.post(`${HS(c.tenantId)}/claim`, { token: second })).status).toBe(200);
    expect(await reissueClaimToken(ctx.deps, BigInt(nextPortal()))).toBeNull();
  });
});

describe('access tokens', () => {
  const expire = (installationId: string, ms = -1000) =>
    ctx.owner.oAuthCredential.update({
      where: { installationId },
      data: { accessExpiresAt: new Date(Date.now() + ms) },
    });

  it('reuses a fresh token without calling HubSpot', async () => {
    const c = await company('HS Fresh');
    const portal = await connect(c);
    const before = fake.refreshCalls;
    const got = await ctx.deps.hubspot!.tokens.getAccessToken(c.tenantId);
    expect(got.accessToken).toBe(fake.currentAccessToken(portal));
    expect(fake.refreshCalls).toBe(before);
  });

  it('refreshes an expiring token, persists it encrypted and bumps the lock version', async () => {
    const c = await company('HS Refresh');
    const portal = await connect(c);
    const inst = (await installationOf(c.tenantId))!;
    const old = fake.currentAccessToken(portal);
    await expire(inst.id, 60_000); // inside the 5 minute margin
    const got = await ctx.deps.hubspot!.tokens.getAccessToken(c.tenantId);
    expect(got.accessToken).not.toBe(old);
    expect(got.accessToken).toBe(fake.currentAccessToken(portal));
    const cred = await credentialOf(inst.id);
    expect(cipher().openTokens(cred, credentialAad(inst.id)).accessToken).toBe(got.accessToken);
    expect(cred.accessExpiresAt.getTime()).toBeGreaterThan(Date.now() + 25 * 60_000);
    expect(cred.refreshLockVersion).toBe(1);
  });

  it('refreshes only once when many workers ask at the same time', async () => {
    const c = await company('HS Concurrent');
    await connect(c);
    const inst = (await installationOf(c.tenantId))!;
    await expire(inst.id);
    fake.refreshDelayMs = 150;
    const before = fake.refreshCalls;
    const results = await Promise.all(
      Array.from({ length: 6 }, () => ctx.deps.hubspot!.tokens.getAccessToken(c.tenantId)),
    );
    fake.refreshDelayMs = 0;
    expect(fake.refreshCalls - before).toBe(1);
    expect(new Set(results.map((r) => r.accessToken)).size).toBe(1);
  });

  it('leaves everything untouched on a temporary HubSpot failure and recovers', async () => {
    const c = await company('HS Flaky');
    await connect(c);
    const inst = (await installationOf(c.tenantId))!;
    await expire(inst.id);
    const before = await credentialOf(inst.id);
    fake.failNext('refresh', 503);
    await expect(ctx.deps.hubspot!.tokens.getAccessToken(c.tenantId)).rejects.toThrow();
    const after = await credentialOf(inst.id);
    expect(Buffer.from(after.accessTokenEnc).equals(before.accessTokenEnc)).toBe(true);
    expect((await installationOf(c.tenantId))!.status).toBe('ACTIVE');
    await expect(ctx.deps.hubspot!.tokens.getAccessToken(c.tenantId)).resolves.toBeTruthy();
  });

  it('marks the installation revoked and wipes credentials when HubSpot revokes access', async () => {
    const c = await company('HS Revoked');
    const portal = await connect(c);
    const inst = (await installationOf(c.tenantId))!;
    await expire(inst.id);
    fake.revoke(portal);
    await expect(ctx.deps.hubspot!.tokens.getAccessToken(c.tenantId)).rejects.toBeInstanceOf(
      ConnectionRevokedError,
    );
    expect((await installationOf(c.tenantId))!.status).toBe('REVOKED');
    expect(await ctx.owner.oAuthCredential.count({ where: { installationId: inst.id } })).toBe(0);
    await expect(ctx.deps.hubspot!.tokens.getAccessToken(c.tenantId)).rejects.toBeInstanceOf(
      NotConnectedError,
    );
    const status = await c.client.get(HS(c.tenantId));
    expect(status.body).toMatchObject({ connected: false, installation: { status: 'REVOKED' } });
    // A revoked company can connect again.
    await connect(c);
    expect((await c.client.get(HS(c.tenantId))).body.connected).toBe(true);
  });

  it('is NotConnected for a company that never connected', async () => {
    const c = await company('HS Never');
    await expect(ctx.deps.hubspot!.tokens.getAccessToken(c.tenantId)).rejects.toBeInstanceOf(
      NotConnectedError,
    );
  });

  it('re-seals tokens under a new key after key rotation', async () => {
    const c = await company('HS Rotate');
    const portal = await connect(c);
    const inst = (await installationOf(c.tenantId))!;
    const oldKey = TEST_ENCRYPTION_KEY.split(':')[1]!;
    const rotated = TokenCipher.fromSpec(
      `v2:${Buffer.alloc(32, 9).toString('base64')},v1:${oldKey}`,
    );
    const manager = createTokenManager({
      db: ctx.db,
      cipher: rotated,
      oauth: ctx.deps.hubspot!.oauth,
    });
    const got = await manager.getAccessToken(c.tenantId);
    expect(got.accessToken).toBe(fake.currentAccessToken(portal));
    const cred = await credentialOf(inst.id);
    expect(cred.encKeyId).toBe('v2');
    expect(rotated.openTokens(cred, credentialAad(inst.id)).accessToken).toBe(got.accessToken);
  });
});

describe('disconnecting', () => {
  it('tells HubSpot, wipes the credentials and allows reconnecting', async () => {
    const c = await company('HS Disconnect');
    const portal = await connect(c);
    const inst = (await installationOf(c.tenantId))!;
    const token = fake.currentAccessToken(portal);
    const res = await c.client.post(`${HS(c.tenantId)}/disconnect`);
    expect(res.status).toBe(204);
    expect(fake.uninstalled).toContainEqual({ hubId: portal, token });
    expect(await ctx.owner.oAuthCredential.count({ where: { installationId: inst.id } })).toBe(0);
    const row = (await installationOf(c.tenantId))!;
    expect(row.status).toBe('DISCONNECTED');
    expect(row.disconnectedAt).not.toBeNull();
    expect((await c.client.get(HS(c.tenantId))).body).toMatchObject({
      connected: false,
      installation: { status: 'DISCONNECTED' },
    });
    expect((await c.client.post(`${HS(c.tenantId)}/disconnect`)).status).toBe(409);
    await connect(c, portal); // the same portal can come back; history is kept
    expect(await ctx.owner.hubSpotInstallation.count({ where: { tenantId: c.tenantId } })).toBe(2);
    const audited = await ctx.owner.auditLog.count({
      where: { tenantId: c.tenantId, action: 'hubspot.disconnected' },
    });
    expect(audited).toBe(1);
  });

  it('frees the portal for another company', async () => {
    const a = await company('HS Free A');
    const b = await company('HS Free B');
    const portal = await connect(a);
    await a.client.post(`${HS(a.tenantId)}/disconnect`);
    await connect(b, portal);
    expect((await installationOf(b.tenantId))!.status).toBe('ACTIVE');
  });

  it('still disconnects locally if HubSpot cannot be told', async () => {
    const c = await company('HS Offline');
    await connect(c);
    fake.failNext('uninstall', 500);
    expect((await c.client.post(`${HS(c.tenantId)}/disconnect`)).status).toBe(204);
    expect((await installationOf(c.tenantId))!.status).toBe('DISCONNECTED');
  });

  it('succeeds when HubSpot had already revoked access', async () => {
    const c = await company('HS Gone');
    const portal = await connect(c);
    const inst = (await installationOf(c.tenantId))!;
    await ctx.owner.oAuthCredential.update({
      where: { installationId: inst.id },
      data: { accessExpiresAt: new Date(Date.now() - 1000) },
    });
    fake.revoke(portal);
    expect((await c.client.post(`${HS(c.tenantId)}/disconnect`)).status).toBe(204);
    expect((await installationOf(c.tenantId))!.status).toBe('REVOKED');
  });

  it('is admin-only and company-scoped', async () => {
    const c = await company('HS Disc Perm');
    await connect(c);
    const agent = await seedFieldAgent(ctx, c.tenantId);
    const agentClient = await signIn(ctx, agent.email);
    expect((await agentClient.post(`${HS(c.tenantId)}/disconnect`)).status).toBe(403);
    const other = await company('HS Disc Other');
    expect((await other.client.post(`${HS(c.tenantId)}/disconnect`)).status).toBe(404);
    expect((await installationOf(c.tenantId))!.status).toBe('ACTIVE');
  });
});

describe('database isolation for portal lookups', () => {
  it('hides installations from the app role unless a portal is named, and shows only that one', async () => {
    const a = await company('HS Rls A');
    const b = await company('HS Rls B');
    const pa = await connect(a);
    const pb = await connect(b);
    expect(await ctx.db.hubSpotInstallation.count()).toBe(0);
    const seen = await withPortal(ctx.db, pa, (tx) => tx.hubSpotInstallation.findMany());
    expect(seen).toHaveLength(1);
    expect(seen[0]!.tenantId).toBe(a.tenantId);
    expect(
      await withPortal(ctx.db, nextPortal(), (tx) => tx.hubSpotInstallation.findMany()),
    ).toEqual([]);
    // Credentials are never reachable through the portal lookup.
    expect(await withPortal(ctx.db, pb, (tx) => tx.oAuthCredential.count())).toBe(0);
    await a.client.post(`${HS(a.tenantId)}/disconnect`);
    expect(await withPortal(ctx.db, pa, (tx) => tx.hubSpotInstallation.findMany())).toEqual([]);
  });
});

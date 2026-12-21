import { randomUUID } from 'node:crypto';
import { generateToken, hashToken } from '@hey-agent/auth';
import { Prisma, withPortal, withTenant, withUser, type Tx } from '@hey-agent/database';
import {
  ConnectionRevokedError,
  HubSpotApiError,
  NotConnectedError,
  REQUIRED_CRM_SCOPES,
  credentialAad,
  isHubSpotReturnUrl,
  type HubSpotServices,
  type TokenSet,
} from '@hey-agent/hubspot-client';
import type { AppDeps } from '../../deps';
import { AppError } from '../../errors';
import { audit } from '../../lib/audit';

const STATE_TTL_MS = 10 * 60 * 1000;
const PENDING_TTL_MS = 24 * 60 * 60 * 1000;

interface Ctx {
  tenantId: string;
  userId: string;
}
interface Info {
  ip?: string | undefined;
}

export type CallbackQuery = {
  code?: string;
  state?: string;
  returnUrl?: string;
  error?: string;
};

/** Reasons shown to the user after a failed connection. Stable codes; the web app words them. */
export type ConnectFailure =
  | 'access_denied'
  | 'invalid_request'
  | 'session_required'
  | 'invalid_state'
  | 'not_admin'
  | 'exchange_failed'
  | 'missing_scopes'
  | 'portal_in_use'
  | 'already_connected';

type SaveResult = 'ok' | 'portal_in_use' | 'already_connected';

const notConfigured = () =>
  new AppError(503, 'HUBSPOT_NOT_CONFIGURED', 'The HubSpot integration is not configured');

function requireHubSpot(deps: AppDeps): HubSpotServices {
  if (!deps.hubspot) throw notConfigured();
  return deps.hubspot;
}

export const callbackUrl = (deps: AppDeps) =>
  `${deps.env.PUBLIC_API_URL}/api/v1/hubspot/oauth/callback`;

const webUrl = (deps: AppDeps, params: Record<string, string>, hash?: string) => {
  const url = new URL('/app/hubspot', deps.env.WEB_URL);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  if (hash) url.hash = hash;
  return url.toString();
};

const hasRequiredScopes = (scopes: string[]) =>
  REQUIRED_CRM_SCOPES.every((s) => scopes.includes(s));

const isUniqueViolation = (err: unknown) =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

// ───────────────────────────── Connect (flow A) ─────────────────────────────

/** Starts a connection from inside Hey! Agent. The returned URL is where the browser goes next. */
export async function startConnect(deps: AppDeps, ctx: Ctx): Promise<{ url: string }> {
  const hs = requireHubSpot(deps);
  const active = await withTenant(deps.db, ctx, (tx) =>
    tx.hubSpotInstallation.findFirst({
      where: { tenantId: ctx.tenantId, status: 'ACTIVE' },
      select: { id: true },
    }),
  );
  if (active)
    throw new AppError(409, 'ALREADY_CONNECTED', 'HubSpot is already connected. Disconnect first.');

  const state = generateToken();
  const now = Date.now();
  await deps.db.oAuthState.create({
    data: {
      stateHash: hashToken(state),
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      expiresAt: new Date(now + STATE_TTL_MS),
    },
  });
  // Housekeeping: states are single-use and short-lived; drop anything long dead.
  await deps.db.oAuthState.deleteMany({ where: { expiresAt: { lt: new Date(now - 86_400_000) } } });
  return { url: hs.oauth.authorizeUrl({ redirectUri: callbackUrl(deps), state }) };
}

/**
 * Stores a verified token set as this tenant's installation. Refuses to take a portal that is
 * ACTIVE for another company, and refuses a second portal for a tenant that already has one.
 */
async function saveInstallation(
  deps: AppDeps,
  hs: HubSpotServices,
  ctx: { tenantId: string; userId?: string },
  tokens: TokenSet,
): Promise<SaveResult> {
  const portalId = BigInt(tokens.hubId);
  const elsewhere = await withPortal(deps.db, portalId, (tx) =>
    tx.hubSpotInstallation.findFirst({
      where: { portalId, status: 'ACTIVE' },
      select: { tenantId: true },
    }),
  );
  if (elsewhere && elsewhere.tenantId !== ctx.tenantId) return 'portal_in_use';

  try {
    return await withTenant(
      deps.db,
      ctx.userId ? { tenantId: ctx.tenantId, userId: ctx.userId } : { tenantId: ctx.tenantId },
      (tx) => writeInstallation(tx, hs, ctx, portalId, tokens),
    );
  } catch (err) {
    // The partial unique indexes are the final guard against two tenants racing for one portal.
    if (isUniqueViolation(err)) return 'portal_in_use';
    throw err;
  }
}

async function writeInstallation(
  tx: Tx,
  hs: HubSpotServices,
  ctx: { tenantId: string; userId?: string },
  portalId: bigint,
  tokens: TokenSet,
): Promise<SaveResult> {
  const accessExpiresAt = new Date(Date.now() + tokens.expiresIn * 1000);
  const active = await tx.hubSpotInstallation.findFirst({
    where: { tenantId: ctx.tenantId, status: 'ACTIVE' },
    select: { id: true, portalId: true },
  });
  if (active && active.portalId !== portalId) return 'already_connected';

  if (active) {
    // Same portal authorising again (e.g. new scopes): replace the credentials in place.
    const sealed = hs.cipher.sealTokens(tokens, credentialAad(active.id));
    await tx.oAuthCredential.upsert({
      where: { installationId: active.id },
      update: { ...sealed, accessExpiresAt, refreshLockVersion: { increment: 1 } },
      create: { tenantId: ctx.tenantId, installationId: active.id, ...sealed, accessExpiresAt },
    });
    await tx.hubSpotInstallation.update({
      where: { id: active.id },
      data: { scopes: tokens.scopes },
    });
    await audit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId ?? null,
      action: 'hubspot.reauthorized',
      entity: 'hubspot_installation',
      entityId: active.id,
      metadata: { portalId: tokens.hubId },
    });
    return 'ok';
  }

  const id = randomUUID();
  await tx.hubSpotInstallation.create({
    data: {
      id,
      tenantId: ctx.tenantId,
      portalId,
      scopes: tokens.scopes,
      connectedById: ctx.userId ?? null,
    },
  });
  await tx.oAuthCredential.create({
    data: {
      tenantId: ctx.tenantId,
      installationId: id,
      ...hs.cipher.sealTokens(tokens, credentialAad(id)),
      accessExpiresAt,
    },
  });
  await audit(tx, {
    tenantId: ctx.tenantId,
    actorUserId: ctx.userId ?? null,
    action: 'hubspot.connected',
    entity: 'hubspot_installation',
    entityId: id,
    metadata: { portalId: tokens.hubId },
  });
  return 'ok';
}

// ───────────────────────────── OAuth callback ─────────────────────────────

/**
 * Handles HubSpot's redirect to our callback. Two shapes arrive here:
 *  - Flow A (`state` present): an admin started the connection inside Hey! Agent.
 *  - Flow B (no `state`): installed from HubSpot (Marketplace or an install URL). We don't know
 *    which company this is yet, so credentials are parked in a pending installation.
 * Returns where to redirect the browser. Never reveals tokens or HubSpot's error text.
 */
export async function handleCallback(
  deps: AppDeps,
  query: CallbackQuery,
  sessionUserId: string | undefined,
  info: Info,
): Promise<{ redirect: string }> {
  const fail = (reason: ConnectFailure) => ({ redirect: webUrl(deps, { error: reason }) });
  if (query.error) return fail('access_denied');
  if (!query.code) return fail('invalid_request');
  const hs = deps.hubspot;
  if (!hs) throw notConfigured();
  return query.state
    ? connectFromApp(deps, hs, query.code, query.state, sessionUserId, fail)
    : installFromHubSpot(deps, hs, query.code, query.returnUrl, info);
}

async function connectFromApp(
  deps: AppDeps,
  hs: HubSpotServices,
  code: string,
  state: string,
  sessionUserId: string | undefined,
  fail: (reason: ConnectFailure) => { redirect: string },
): Promise<{ redirect: string }> {
  // The signed-in browser must be the one that started the flow. A state minted by someone
  // else (login CSRF) does not match this session and is rejected without being consumed.
  if (!sessionUserId) return fail('session_required');
  const stateHash = hashToken(state);
  const consumed = await deps.db.oAuthState.updateMany({
    where: {
      stateHash,
      userId: sessionUserId,
      consumedAt: null,
      expiresAt: { gt: new Date() },
    },
    data: { consumedAt: new Date() },
  });
  if (consumed.count !== 1) return fail('invalid_state');
  const record = await deps.db.oAuthState.findUniqueOrThrow({ where: { stateHash } });

  // Re-check at callback time: the admin may have been demoted or removed since they clicked.
  const admin = await withUser(deps.db, sessionUserId, (tx) =>
    tx.tenantMember.findFirst({
      where: {
        tenantId: record.tenantId,
        userId: sessionUserId,
        role: 'COMPANY_ADMIN',
        status: 'ACTIVE',
        deletedAt: null,
      },
      select: { id: true },
    }),
  );
  if (!admin) return fail('not_admin');

  let tokens: TokenSet;
  try {
    tokens = await hs.oauth.exchangeCode(code, callbackUrl(deps));
  } catch (err) {
    deps.logger.warn(
      { code: err instanceof HubSpotApiError ? err.code : 'unknown' },
      'hubspot code exchange failed',
    );
    return fail('exchange_failed');
  }
  if (!hasRequiredScopes(tokens.scopes)) return fail('missing_scopes');

  const result = await saveInstallation(
    deps,
    hs,
    { tenantId: record.tenantId, userId: sessionUserId },
    tokens,
  );
  return result === 'ok' ? { redirect: webUrl(deps, { status: 'connected' }) } : fail(result);
}

async function installFromHubSpot(
  deps: AppDeps,
  hs: HubSpotServices,
  code: string,
  returnUrl: string | undefined,
  info: Info,
): Promise<{ redirect: string }> {
  // Validate before spending the one-time code, and never redirect anywhere but HubSpot.
  if (returnUrl !== undefined && !isHubSpotReturnUrl(returnUrl))
    throw new AppError(400, 'INVALID_RETURN_URL', 'Invalid return URL');

  let tokens: TokenSet;
  try {
    tokens = await hs.oauth.exchangeCode(code, callbackUrl(deps));
  } catch (err) {
    deps.logger.warn(
      { code: err instanceof HubSpotApiError ? err.code : 'unknown' },
      'hubspot code exchange failed',
    );
    throw new AppError(400, 'EXCHANGE_FAILED', 'HubSpot did not accept this authorisation');
  }
  if (!hasRequiredScopes(tokens.scopes))
    throw new AppError(400, 'MISSING_SCOPES', 'The required HubSpot permissions were not granted');

  const portalId = BigInt(tokens.hubId);
  // Already installed for a company (re-authorising, e.g. after a scope change): update in place.
  const existing = await withPortal(deps.db, portalId, (tx) =>
    tx.hubSpotInstallation.findFirst({
      where: { portalId, status: 'ACTIVE' },
      select: { tenantId: true },
    }),
  );
  if (existing) {
    await saveInstallation(deps, hs, { tenantId: existing.tenantId }, tokens);
    return { redirect: returnUrl ?? webUrl(deps, { status: 'connected' }) };
  }

  const claimToken = generateToken();
  const id = randomUUID();
  await deps.db.$transaction(async (tx) => {
    // One pending installation per portal: a newer authorisation replaces the older one.
    await tx.pendingInstallation.deleteMany({ where: { portalId } });
    await tx.pendingInstallation.create({
      data: {
        id,
        portalId,
        scopes: tokens.scopes,
        ...hs.cipher.sealTokens(tokens, pendingAad(id)),
        accessExpiresAt: new Date(Date.now() + tokens.expiresIn * 1000),
        claimTokenHash: hashToken(claimToken),
        expiresAt: new Date(Date.now() + PENDING_TTL_MS),
      },
    });
    await tx.pendingInstallation.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  });
  deps.logger.info({ portalId: tokens.hubId, ip: info.ip }, 'hubspot installation awaiting claim');

  // Marketplace installs must return to HubSpot; the claim token reaches the portal's admin
  // through the signed App Home. An install with no returnUrl came from this very browser, so
  // it can claim straight away. The token goes in the URL fragment: never sent to any server.
  return {
    redirect: returnUrl ?? webUrl(deps, { status: 'pending' }, `claim=${claimToken}`),
  };
}

const pendingAad = (pendingId: string) => `pending:${pendingId}`;

// ───────────────────────────── Claim (flow B) ─────────────────────────────

const invalidClaim = () =>
  new AppError(400, 'INVALID_CLAIM', 'This setup link is invalid or has expired');

/** Attaches a pending installation to the admin's company. The token is single-use. */
export async function claimInstallation(deps: AppDeps, ctx: Ctx, token: string, info: Info) {
  const hs = requireHubSpot(deps);
  const hash = hashToken(token);
  const pending = await deps.db.pendingInstallation.findUnique({ where: { claimTokenHash: hash } });
  if (!pending || pending.expiresAt <= new Date()) throw invalidClaim();

  const elsewhere = await withPortal(deps.db, pending.portalId, (tx) =>
    tx.hubSpotInstallation.findFirst({
      where: { portalId: pending.portalId, status: 'ACTIVE' },
      select: { tenantId: true },
    }),
  );
  if (elsewhere && elsewhere.tenantId !== ctx.tenantId)
    throw new AppError(
      409,
      'PORTAL_IN_USE',
      'This HubSpot account is already connected to another company',
    );

  let result: SaveResult;
  try {
    result = await withTenant(deps.db, ctx, async (tx) => {
      // The delete is the atomic gate: of two simultaneous claims only one removes the row.
      const gate = await tx.pendingInstallation.deleteMany({
        where: { id: pending.id, claimTokenHash: hash, expiresAt: { gt: new Date() } },
      });
      if (gate.count !== 1) throw invalidClaim();
      const tokens = hs.cipher.openTokens(pending, pendingAad(pending.id));
      const outcome = await writeInstallation(tx, hs, ctx, pending.portalId, {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresIn: Math.max(0, Math.round((pending.accessExpiresAt.getTime() - Date.now()) / 1000)),
        hubId: Number(pending.portalId),
        scopes: pending.scopes,
      });
      // A failed outcome must undo the delete, so surface it as an error and roll back.
      if (outcome !== 'ok') throw new ClaimConflict(outcome);
      return outcome;
    });
  } catch (err) {
    if (err instanceof ClaimConflict) throw conflictError(err.reason);
    if (isUniqueViolation(err)) throw conflictError('portal_in_use');
    throw err;
  }
  deps.logger.info({ ip: info.ip }, 'hubspot installation claimed');
  return result;
}

class ClaimConflict extends Error {
  constructor(readonly reason: Exclude<SaveResult, 'ok'>) {
    super(reason);
  }
}
const conflictError = (reason: Exclude<SaveResult, 'ok'>) =>
  reason === 'portal_in_use'
    ? new AppError(
        409,
        'PORTAL_IN_USE',
        'This HubSpot account is already connected to another company',
      )
    : new AppError(409, 'ALREADY_CONNECTED', 'HubSpot is already connected. Disconnect first.');

/**
 * For the signed App Home (Phase 9): the portal admin asks for a fresh claim token. Only a hash
 * is stored, so a new token replaces the old one. Returns null when nothing is waiting.
 */
export async function reissueClaimToken(deps: AppDeps, portalId: bigint): Promise<string | null> {
  const pending = await deps.db.pendingInstallation.findFirst({
    where: { portalId, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
    select: { id: true },
  });
  if (!pending) return null;
  const token = generateToken();
  await deps.db.pendingInstallation.update({
    where: { id: pending.id },
    data: { claimTokenHash: hashToken(token) },
  });
  return token;
}

// ───────────────────────────── Status & disconnect ─────────────────────────────

export async function getStatus(deps: AppDeps, ctx: Ctx) {
  const latest = await withTenant(deps.db, ctx, (tx) =>
    tx.hubSpotInstallation.findFirst({
      where: { tenantId: ctx.tenantId },
      orderBy: { installedAt: 'desc' },
      select: {
        status: true,
        portalId: true,
        scopes: true,
        installedAt: true,
        disconnectedAt: true,
      },
    }),
  );
  return {
    configured: Boolean(deps.hubspot),
    connected: latest?.status === 'ACTIVE',
    // Deliberately no tokens, no credential fields: this is all the browser ever learns.
    installation: latest
      ? {
          status: latest.status,
          portalId: latest.portalId.toString(),
          scopes: latest.scopes,
          installedAt: latest.installedAt.toISOString(),
          disconnectedAt: latest.disconnectedAt?.toISOString() ?? null,
        }
      : null,
  };
}

/**
 * Disconnects: tells HubSpot (required for Marketplace certification), then wipes our copy of
 * the credentials. If HubSpot cannot be reached the local disconnect still happens, so a customer
 * is never stuck connected.
 */
export async function disconnect(deps: AppDeps, ctx: Ctx, info: Info): Promise<void> {
  const hs = requireHubSpot(deps);
  let accessToken: string | null = null;
  let alreadyRevoked = false;
  try {
    accessToken = (await hs.tokens.getAccessToken(ctx.tenantId)).accessToken;
  } catch (err) {
    if (err instanceof NotConnectedError)
      throw new AppError(409, 'NOT_CONNECTED', 'HubSpot is not connected');
    if (err instanceof ConnectionRevokedError) alreadyRevoked = true;
    else deps.logger.warn({ err: (err as Error).name }, 'could not obtain token to disconnect');
  }
  if (accessToken) {
    try {
      await hs.oauth.uninstall(accessToken);
    } catch (err) {
      deps.logger.warn(
        { code: err instanceof HubSpotApiError ? err.code : 'unknown' },
        'hubspot uninstall call failed',
      );
    }
  }
  await withTenant(deps.db, ctx, async (tx) => {
    const active = await tx.hubSpotInstallation.findFirst({
      where: { tenantId: ctx.tenantId, status: 'ACTIVE' },
      select: { id: true, portalId: true },
    });
    if (!active) {
      if (alreadyRevoked) return;
      throw new AppError(409, 'NOT_CONNECTED', 'HubSpot is not connected');
    }
    await tx.oAuthCredential.deleteMany({ where: { installationId: active.id } });
    await tx.hubSpotInstallation.update({
      where: { id: active.id },
      data: { status: 'DISCONNECTED', disconnectedAt: new Date() },
    });
    await audit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'hubspot.disconnected',
      entity: 'hubspot_installation',
      entityId: active.id,
      ip: info.ip,
      metadata: { portalId: Number(active.portalId) },
    });
  });
}

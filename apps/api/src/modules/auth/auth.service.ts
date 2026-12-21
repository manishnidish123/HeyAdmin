import { randomUUID } from 'node:crypto';
import {
  generateToken,
  hashPassword,
  hashToken,
  verifyDummyPassword,
  verifyPassword,
} from '@hey-agent/auth';
import { Prisma, withTenant, withUser } from '@hey-agent/database';
import type { LoginInput, RegisterInput } from '@hey-agent/shared';
import type { AppDeps } from '../../deps';
import { AppError, forbidden } from '../../errors';
import {
  accountExistsMessage,
  resetPasswordMessage,
  verifyEmailMessage,
} from '../../email/templates';
import { audit } from '../../lib/audit';
import { slugify, withRandomSuffix } from '../../lib/slug';

const HOUR_MS = 60 * 60 * 1000;
const VERIFY_TTL_MS = 24 * HOUR_MS;
const RESET_TTL_MS = HOUR_MS;
const MAX_FAILED_LOGINS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;

export interface RequestInfo {
  ip?: string;
  userAgent?: string;
}

const invalidCredentials = () =>
  new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
const invalidToken = () =>
  new AppError(400, 'INVALID_TOKEN', 'This link is invalid or has expired');

/** Sends without blocking the response, so timing does not reveal whether an account exists. */
function sendInBackground(
  { email, logger }: AppDeps,
  message: Parameters<AppDeps['email']['send']>[0],
): void {
  email.send(message).catch((err: unknown) => logger.error({ err }, 'failed to send email'));
}

/**
 * Registers a company workspace and its first admin. The response never reveals whether the
 * email is already registered: existing addresses get an "account exists" email instead.
 */
export async function register(
  deps: AppDeps,
  input: RegisterInput,
  info: RequestInfo,
): Promise<void> {
  const { db, env } = deps;
  // Hash first, always, so response time is the same for new and existing emails.
  const passwordHash = await hashPassword(input.password);
  const baseSlug = slugify(input.companyName);

  for (let attempt = 0; attempt < 5; attempt++) {
    const existing = await db.user.findUnique({
      where: { email: input.email },
      select: { id: true },
    });
    if (existing) {
      sendInBackground(deps, accountExistsMessage(input.email, `${env.WEB_URL}/login`));
      return;
    }

    const tenantId = randomUUID();
    const userId = randomUUID();
    const slug = attempt === 0 ? baseSlug : withRandomSuffix(baseSlug);
    const verifyToken = generateToken();
    try {
      // One transaction with the new tenant as context: the user, workspace and admin
      // membership are created together or not at all.
      await withTenant(db, { tenantId, userId }, async (tx) => {
        await tx.user.create({
          data: { id: userId, email: input.email, passwordHash, name: input.name },
        });
        await tx.tenant.create({ data: { id: tenantId, name: input.companyName, slug } });
        await tx.tenantMember.create({ data: { tenantId, userId, role: 'COMPANY_ADMIN' } });
        await tx.userToken.create({
          data: {
            userId,
            type: 'EMAIL_VERIFICATION',
            tokenHash: hashToken(verifyToken),
            expiresAt: new Date(Date.now() + VERIFY_TTL_MS),
          },
        });
        await audit(tx, {
          tenantId,
          actorUserId: userId,
          action: 'tenant.registered',
          entity: 'tenant',
          entityId: tenantId,
          ip: info.ip,
        });
      });
    } catch (err) {
      // Unique violation: either the email was taken in a race, or the slug collided.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') continue;
      throw err;
    }
    sendInBackground(
      deps,
      verifyEmailMessage(
        input.email,
        input.name,
        `${env.WEB_URL}/verify-email?token=${verifyToken}`,
      ),
    );
    return;
  }
  throw new AppError(
    503,
    'REGISTRATION_UNAVAILABLE',
    'Could not create the workspace, please try again',
  );
}

/** Consumes a single-use token atomically; returns the user it belonged to. */
async function consumeToken(
  { db }: AppDeps,
  token: string,
  type: 'EMAIL_VERIFICATION' | 'PASSWORD_RESET',
): Promise<string> {
  const record = await db.userToken.findUnique({ where: { tokenHash: hashToken(token) } });
  const now = new Date();
  if (!record || record.type !== type || record.usedAt || record.expiresAt <= now)
    throw invalidToken();
  // updateMany with usedAt: null makes the claim atomic: a second concurrent use matches 0 rows.
  const claimed = await db.userToken.updateMany({
    where: { id: record.id, usedAt: null },
    data: { usedAt: now },
  });
  if (claimed.count !== 1) throw invalidToken();
  return record.userId;
}

export async function verifyEmail(deps: AppDeps, token: string): Promise<void> {
  const userId = await consumeToken(deps, token, 'EMAIL_VERIFICATION');
  await deps.db.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } });
}

export interface LoginResult {
  sessionToken: string;
  expiresAt: Date;
  userId: string;
}

export async function login(
  deps: AppDeps,
  input: LoginInput,
  info: RequestInfo,
): Promise<LoginResult> {
  const { db, env } = deps;
  const now = new Date();
  const user = await db.user.findUnique({ where: { email: input.email } });

  // Unknown, disabled or locked accounts get the same response as a wrong password,
  // after the same amount of hashing work.
  if (!user || user.status !== 'ACTIVE' || (user.lockedUntil && user.lockedUntil > now)) {
    await verifyDummyPassword(input.password);
    await audit(db, {
      action: 'auth.login_failed',
      ip: info.ip,
      metadata: { reason: user ? 'locked_or_disabled' : 'unknown' },
    });
    throw invalidCredentials();
  }

  if (!(await verifyPassword(user.passwordHash, input.password))) {
    const updated = await db.user.update({
      where: { id: user.id },
      data: { failedLoginCount: { increment: 1 } },
      select: { failedLoginCount: true },
    });
    if (updated.failedLoginCount >= MAX_FAILED_LOGINS) {
      await db.user.update({
        where: { id: user.id },
        data: { failedLoginCount: 0, lockedUntil: new Date(now.getTime() + LOCKOUT_MS) },
      });
      await audit(db, { actorUserId: user.id, action: 'auth.account_locked', ip: info.ip });
    }
    await audit(db, {
      actorUserId: user.id,
      action: 'auth.login_failed',
      ip: info.ip,
      metadata: { reason: 'bad_password' },
    });
    throw invalidCredentials();
  }

  // Only reveal "not verified" once the password is proven correct (no enumeration).
  if (!user.emailVerifiedAt)
    throw forbidden('EMAIL_NOT_VERIFIED', 'Please verify your email before signing in');

  // Always mint a fresh session token server-side: a client-supplied or pre-login session
  // identifier is never reused (prevents session fixation).
  const sessionToken = generateToken();
  const expiresAt = new Date(now.getTime() + env.SESSION_TTL_DAYS * 24 * HOUR_MS);
  const firstMembership = await withUser(db, user.id, (tx) =>
    tx.tenantMember.findFirst({
      where: { userId: user.id, status: 'ACTIVE', deletedAt: null },
      orderBy: { createdAt: 'asc' },
      select: { tenantId: true },
    }),
  );
  await db.session.create({
    data: {
      tokenHash: hashToken(sessionToken),
      userId: user.id,
      activeTenantId: firstMembership?.tenantId ?? null,
      ip: info.ip,
      userAgent: info.userAgent?.slice(0, 300),
      expiresAt,
    },
  });
  await db.user.update({
    where: { id: user.id },
    data: { failedLoginCount: 0, lockedUntil: null },
  });
  await audit(db, { tenantId: null, actorUserId: user.id, action: 'auth.login', ip: info.ip });
  return { sessionToken, expiresAt, userId: user.id };
}

export async function logout(
  deps: AppDeps,
  sessionId: string,
  userId: string,
  info: RequestInfo,
): Promise<void> {
  await deps.db.session.updateMany({
    where: { id: sessionId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  await audit(deps.db, { actorUserId: userId, action: 'auth.logout', ip: info.ip });
}

/** Always succeeds from the caller's point of view; the email is only sent for real accounts. */
export async function forgotPassword(deps: AppDeps, email: string): Promise<void> {
  const { db, env } = deps;
  const user = await db.user.findUnique({ where: { email } });
  if (!user || user.status !== 'ACTIVE') return;

  const token = generateToken();
  await db.$transaction([
    // Older unused reset links stop working once a new one is issued.
    db.userToken.updateMany({
      where: { userId: user.id, type: 'PASSWORD_RESET', usedAt: null },
      data: { usedAt: new Date() },
    }),
    db.userToken.create({
      data: {
        userId: user.id,
        type: 'PASSWORD_RESET',
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + RESET_TTL_MS),
      },
    }),
  ]);
  sendInBackground(
    deps,
    resetPasswordMessage(user.email, user.name, `${env.WEB_URL}/reset-password?token=${token}`),
  );
}

export async function resetPassword(
  deps: AppDeps,
  token: string,
  password: string,
  info: RequestInfo,
): Promise<void> {
  const { db } = deps;
  const userId = await consumeToken(deps, token, 'PASSWORD_RESET');
  const passwordHash = await hashPassword(password);
  const now = new Date();
  await db.$transaction([
    db.user.update({
      where: { id: userId },
      // Receiving the reset email also proves control of the address.
      data: { passwordHash, failedLoginCount: 0, lockedUntil: null, emailVerifiedAt: now },
    }),
    // A password change signs the user out everywhere.
    db.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } }),
  ]);
  await audit(db, { actorUserId: userId, action: 'auth.password_reset', ip: info.ip });
}

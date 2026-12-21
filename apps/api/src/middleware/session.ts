import type { RequestHandler } from 'express';
import { hashToken } from '@hey-agent/auth';
import type { AppDeps } from '../deps';
import { unauthorized } from '../errors';

const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export function sessionCookieName(isProduction: boolean): string {
  // __Host- prefix: Secure, Path=/, no Domain, so subdomains cannot overwrite the cookie.
  return isProduction ? '__Host-heyagent_sid' : 'heyagent_sid';
}

/** Resolves the session cookie to `req.auth`. Invalid, expired or revoked sessions are ignored. */
export function sessionMiddleware({ db, env }: AppDeps): RequestHandler {
  const cookieName = sessionCookieName(env.NODE_ENV === 'production');
  return async (req, _res, next) => {
    const raw: unknown = req.cookies?.[cookieName];
    if (typeof raw !== 'string' || raw.length === 0) return next();

    const session = await db.session.findUnique({
      where: { tokenHash: hashToken(raw) },
      include: { user: { select: { id: true, status: true, isPlatformAdmin: true } } },
    });
    const now = new Date();
    if (
      !session ||
      session.revokedAt ||
      session.expiresAt <= now ||
      session.user.status !== 'ACTIVE'
    ) {
      return next();
    }
    if (now.getTime() - session.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
      await db.session.update({ where: { id: session.id }, data: { lastSeenAt: now } });
    }
    req.auth = {
      userId: session.user.id,
      sessionId: session.id,
      isPlatformAdmin: session.user.isPlatformAdmin,
    };
    next();
  };
}

export const requireAuth: RequestHandler = (req, _res, next) => {
  if (!req.auth) throw unauthorized();
  next();
};

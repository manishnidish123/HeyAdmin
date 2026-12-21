import type { Response } from 'express';
import type { Env } from '@hey-agent/config';
import { sessionCookieName } from '../middleware/session';

export function setSessionCookie(res: Response, env: Env, token: string, expires: Date): void {
  const isProd = env.NODE_ENV === 'production';
  res.cookie(sessionCookieName(isProd), token, {
    httpOnly: true, // not readable by page scripts (XSS cannot steal it)
    secure: isProd, // __Host- prefix requires Secure in production
    sameSite: 'lax',
    path: '/',
    expires,
  });
}

export function clearSessionCookie(res: Response, env: Env): void {
  const isProd = env.NODE_ENV === 'production';
  res.clearCookie(sessionCookieName(isProd), {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
    path: '/',
  });
}

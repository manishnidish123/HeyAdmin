import type { RequestHandler } from 'express';
import { forbidden } from '../errors';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
export const CSRF_HEADER = 'x-heyagent-csrf';

/**
 * CSRF defence for cookie-authenticated requests, on top of SameSite=Lax cookies:
 * unsafe methods must come from an allowed Origin AND carry a custom header. A cross-site
 * page cannot set that header without a CORS preflight, which we never approve.
 * Signed server-to-server routes (HubSpot webhooks) are mounted outside this guard.
 */
export function csrfGuard(allowedOrigins: string[]): RequestHandler {
  const allowed = new Set(allowedOrigins);
  return (req, _res, next) => {
    if (SAFE_METHODS.has(req.method)) return next();
    const origin = req.get('origin');
    if (!origin || !allowed.has(origin))
      throw forbidden('CSRF_ORIGIN', 'Request origin not allowed');
    if (req.get(CSRF_HEADER) !== '1') throw forbidden('CSRF_HEADER', 'Missing CSRF header');
    next();
  };
}

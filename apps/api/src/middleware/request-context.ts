import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import type { Logger } from 'pino';

const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;

/**
 * Gives every request an ID (a caller-supplied one is kept only if it is a plain token, so it
 * cannot inject log lines), echoes it back, and writes one access-log line when the response ends.
 * Query strings are not logged: they can carry single-use tokens.
 */
export function requestContext(logger: Logger): RequestHandler {
  return (req, res, next) => {
    const supplied = req.get('x-request-id');
    const id = supplied && SAFE_REQUEST_ID.test(supplied) ? supplied : randomUUID();
    req.id = id;
    res.setHeader('x-request-id', id);
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      const level = res.statusCode >= 500 ? 'error' : 'info';
      logger[level](
        {
          requestId: id,
          method: req.method,
          path: req.baseUrl + req.path,
          status: res.statusCode,
          ms: Math.round(ms),
        },
        'request',
      );
    });
    next();
  };
}

/** API responses can contain personal data: never let browsers or proxies cache them. */
export const noStore: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
};

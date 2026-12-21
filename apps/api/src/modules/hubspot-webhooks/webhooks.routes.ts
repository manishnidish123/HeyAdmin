import { Router } from 'express';
import { z } from 'zod';
import { verifySignatureV1, verifySignatureV3 } from '@hey-agent/hubspot-client';
import type { WebhookEvent } from '@hey-agent/sync';
import type { AppDeps } from '../../deps';
import { AppError } from '../../errors';

const id = z.number().int().nonnegative();
/** Only the fields we use; anything else HubSpot sends (property values, ...) is dropped. */
const eventSchema = z.object({
  eventId: z.union([z.number(), z.string()]).optional(),
  portalId: id,
  subscriptionType: z.string().max(100).optional(),
  // Some HubSpot payload samples name this field `eventType`.
  eventType: z.string().max(100).optional(),
  objectId: id.optional(),
  primaryObjectId: id.optional(),
  mergedObjectIds: z.array(id).max(1000).optional(),
  occurredAt: z.number().optional(),
});
const bodySchema = z.array(z.unknown()).max(500);

/**
 * Receives HubSpot webhook deliveries. The request is authenticated by HubSpot's signature over
 * the raw bytes (no cookies, outside the CSRF guard). We only validate, enqueue and answer fast:
 * a 2xx means "queued", anything else makes HubSpot retry, so a queue outage returns 503 rather
 * than silently losing events.
 */
export function webhookRoutes(deps: AppDeps): Router {
  const router = Router();

  router.post('/', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const secret = deps.env.HUBSPOT_CLIENT_SECRET;
    if (!secret) throw new AppError(503, 'HUBSPOT_NOT_CONFIGURED', 'HubSpot is not configured');

    const rawBody = req.rawBody ?? Buffer.alloc(0);
    const v3 = req.get('x-hubspot-signature-v3');
    const authentic = v3
      ? verifySignatureV3({
          secret,
          method: req.method,
          // Built from our configured public origin, never from the Host header.
          uri: `${new URL(deps.env.PUBLIC_API_URL).origin}${req.originalUrl}`,
          rawBody,
          timestamp: req.get('x-hubspot-request-timestamp'),
          signature: v3,
        }).ok
      : verifySignatureV1({ secret, rawBody, signature: req.get('x-hubspot-signature') });
    if (!authentic) {
      deps.logger.warn({ path: req.path }, 'rejected unsigned HubSpot webhook');
      throw new AppError(401, 'INVALID_SIGNATURE', 'Request signature is not valid');
    }

    const batch = bodySchema.safeParse(req.body);
    if (!batch.success) throw new AppError(400, 'INVALID_REQUEST', 'Expected an array of events');
    // One malformed event must not make HubSpot retry the whole batch forever: skip it.
    const events: WebhookEvent[] = [];
    for (const raw of batch.data) {
      const parsed = eventSchema.safeParse(raw);
      const type = parsed.success ? (parsed.data.subscriptionType ?? parsed.data.eventType) : null;
      if (!parsed.success || !type) continue;
      const { eventType: _ignored, subscriptionType: _unused, ...rest } = parsed.data;
      void _ignored;
      void _unused;
      events.push({ ...rest, subscriptionType: type });
    }

    if (events.length > 0) {
      if (!deps.webhookQueue)
        throw new AppError(503, 'QUEUE_UNAVAILABLE', 'Cannot accept events right now');
      try {
        await deps.webhookQueue.enqueue(events);
      } catch (err) {
        deps.logger.error(
          { err: err instanceof Error ? err.message : 'unknown' },
          'could not enqueue webhook events',
        );
        throw new AppError(503, 'QUEUE_UNAVAILABLE', 'Cannot accept events right now');
      }
    }
    res.status(200).json({ accepted: events.length });
  });
  return router;
}

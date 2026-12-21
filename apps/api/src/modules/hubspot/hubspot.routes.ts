import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type { AppDeps } from '../../deps';
import { requirePermission } from '../../middleware/tenant';
import { HUBSPOT_PROPERTY_NAME, LOCAL_FIELDS } from '@hey-agent/sync';
import * as service from './hubspot.service';
import * as sync from './sync.service';

const claimSchema = z.object({ token: z.string().min(20).max(200) });
const mappingsSchema = z.object({
  mappings: z
    .array(
      z.object({
        localField: z.enum(LOCAL_FIELDS),
        hubspotProperty: z
          .string()
          .regex(HUBSPOT_PROPERTY_NAME, 'Use lower-case letters, digits and _'),
        overwritePolicy: z.enum(['NEVER', 'IF_EMPTY', 'ALWAYS']),
        enabled: z.boolean(),
      }),
    )
    .min(1)
    .max(LOCAL_FIELDS.length)
    .refine((rows) => new Set(rows.map((r) => r.localField)).size === rows.length, {
      message: 'Each field can only be mapped once',
    }),
});
const idSchema = z.uuid();
const callbackQuerySchema = z.object({
  code: z.string().max(2000).optional(),
  state: z.string().max(200).optional(),
  returnUrl: z.string().max(2000).optional(),
  error: z.string().max(200).optional(),
});

/**
 * HubSpot may frame the callback during Marketplace installs, and the URL carries a one-time
 * code, so it must not be cached or leaked through the Referer header.
 */
const callbackHeaders: RequestHandler = (_req, res, next) => {
  res.removeHeader('X-Frame-Options');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'self' https://*.hubspot.com");
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
};

/** Browser-facing OAuth callback. Mounted outside the tenant router. */
export function hubspotCallbackRoutes(deps: AppDeps): Router {
  const router = Router();
  router.get('/oauth/callback', callbackHeaders, async (req, res) => {
    const query = callbackQuerySchema.parse(req.query);
    const { redirect } = await service.handleCallback(deps, query, req.auth?.userId, {
      ip: req.ip,
    });
    res.redirect(302, redirect);
  });
  return router;
}

/** Admin endpoints under /t/:tenantId/hubspot. */
export function hubspotTenantRoutes(deps: AppDeps): Router {
  const router = Router({ mergeParams: true });
  const ctx = (req: Express.Request) => ({
    tenantId: req.tenant!.tenantId,
    userId: req.auth!.userId,
  });
  router.use(requirePermission('hubspot:manage'));

  router.get('/', async (req, res) => {
    res.json(await service.getStatus(deps, ctx(req)));
  });
  router.post('/connect', async (req, res) => {
    res.json(await service.startConnect(deps, ctx(req)));
  });
  router.post('/claim', async (req, res) => {
    const { token } = claimSchema.parse(req.body);
    await service.claimInstallation(deps, ctx(req), token, { ip: req.ip });
    res.json({ message: 'HubSpot connected' });
  });
  router.get('/mappings', async (req, res) => {
    res.json(await sync.getMappings(deps, ctx(req)));
  });
  router.put('/mappings', async (req, res) => {
    const { mappings } = mappingsSchema.parse(req.body);
    res.json(await sync.saveMappings(deps, ctx(req), mappings, { ip: req.ip }));
  });
  router.get('/sync', async (req, res) => {
    res.json(await sync.getSyncOverview(deps, ctx(req)));
  });
  router.post('/sync/all', async (req, res) => {
    res.status(202).json(await sync.syncAllLeads(deps, ctx(req), { ip: req.ip }));
  });
  router.post('/sync/jobs/:id/retry', async (req, res) => {
    res.status(202).json(await sync.retryJob(deps, ctx(req), idSchema.parse(req.params.id)));
  });
  router.post('/sync/leads/:id', async (req, res) => {
    res.status(202).json(await sync.syncLead(deps, ctx(req), idSchema.parse(req.params.id)));
  });
  router.post('/disconnect', async (req, res) => {
    await service.disconnect(deps, ctx(req), { ip: req.ip });
    res.status(204).end();
  });
  return router;
}

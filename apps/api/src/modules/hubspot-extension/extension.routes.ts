import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { verifySignatureV3 } from '@hey-agent/hubspot-client';
import type { AppDeps } from '../../deps';
import { AppError } from '../../errors';
import * as service from './extension.service';

const portalSchema = z.string().regex(/^\d{1,15}$/);
const objectIdSchema = z.string().regex(/^\d{1,20}$/);

/**
 * Accepts only requests HubSpot signed with this app's client secret (v3). The portal ID is read
 * from the query string only after the signature over that exact URL has been verified, so it
 * cannot be forged or swapped. Cookies and sessions play no part here.
 */
function verifyHubSpot(deps: AppDeps): RequestHandler {
  return (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    const secret = deps.env.HUBSPOT_CLIENT_SECRET;
    if (!secret) throw new AppError(503, 'HUBSPOT_NOT_CONFIGURED', 'HubSpot is not configured');

    // Rebuild the URL from our configured public origin, never from the Host header.
    const uri = `${new URL(deps.env.PUBLIC_API_URL).origin}${req.originalUrl}`;
    const check = verifySignatureV3({
      secret,
      method: req.method,
      uri,
      rawBody: req.rawBody ?? Buffer.alloc(0),
      timestamp: req.get('x-hubspot-request-timestamp'),
      signature: req.get('x-hubspot-signature-v3'),
    });
    if (!check.ok) {
      deps.logger.warn({ reason: check.reason, path: req.path }, 'rejected unsigned HubSpot call');
      throw new AppError(401, 'INVALID_SIGNATURE', 'Request signature is not valid');
    }
    const portal = portalSchema.safeParse(req.query.portalId);
    if (!portal.success) throw new AppError(400, 'INVALID_REQUEST', 'portalId is required');
    req.hubspotPortalId = BigInt(portal.data);
    next();
  };
}

/** Endpoints called by our HubSpot UI extensions through `hubspot.fetch`. */
export function extensionRoutes(deps: AppDeps): Router {
  const router = Router();
  router.use(verifyHubSpot(deps));

  /** Contact app card: what Hey! Agent knows about this HubSpot contact. */
  router.get('/card', async (req, res) => {
    const objectId = objectIdSchema.safeParse(req.query.objectId);
    if (!objectId.success) throw new AppError(400, 'INVALID_REQUEST', 'objectId is required');
    res.json(await service.getCard(deps, req.hubspotPortalId!, objectId.data));
  });

  /** App Home: connection state for this HubSpot account. */
  router.get('/home', async (req, res) => {
    res.json(await service.getHome(deps, req.hubspotPortalId!));
  });

  /** App Home: a one-time link to finish setup after a Marketplace install. */
  router.post('/home/claim-link', async (req, res) => {
    res.json(await service.createClaimLink(deps, req.hubspotPortalId!));
  });

  return router;
}

import cookieParser from 'cookie-parser';
import express, { Router } from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { createHubSpotServices } from '@hey-agent/hubspot-client';
import type { AppDeps } from './deps';
import { errorHandler } from './errors';
import { csrfGuard } from './middleware/csrf';
import { noStore, requestContext } from './middleware/request-context';
import { sessionMiddleware } from './middleware/session';
import { tenantAccess } from './middleware/tenant';
import { authRoutes } from './modules/auth/auth.routes';
import { meRoutes } from './modules/me/me.routes';
import { onboardingRoutes } from './modules/onboarding/onboarding.routes';
import { agentsRoutes } from './modules/agents/agents.routes';
import { followUpsRoutes, leadsRoutes, visitsRoutes } from './modules/leads/leads.routes';
import { territoriesRoutes } from './modules/territories/territories.routes';
import { reportsRoutes } from './modules/reports/reports.routes';
import { webhookRoutes } from './modules/hubspot-webhooks/webhooks.routes';
import { extensionRoutes } from './modules/hubspot-extension/extension.routes';
import { hubspotCallbackRoutes, hubspotTenantRoutes } from './modules/hubspot/hubspot.routes';
import { dashboardRoutes } from './modules/dashboard/dashboard.routes';

/** Builds the Express app. Kept separate from server.ts so tests can mount it without a port. */
export function createApp(input: AppDeps) {
  // Unless the caller supplies them (tests), build HubSpot services from the environment.
  const deps: AppDeps = {
    ...input,
    hubspot:
      input.hubspot !== undefined ? input.hubspot : createHubSpotServices(input.env, input.db),
  };
  const { db, env, logger } = deps;
  const app = express();
  app.disable('x-powered-by');
  // Only trust X-Forwarded-For when we really sit behind that many proxies (ngrok, load balancer).
  app.set('trust proxy', env.TRUST_PROXY);
  app.use(requestContext(logger));
  // The API only returns JSON, so the strictest possible policy applies: nothing may load or frame it.
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"] },
      },
      referrerPolicy: { policy: 'no-referrer' },
      crossOriginResourcePolicy: { policy: 'same-site' },
      strictTransportSecurity: { maxAge: 63072000, includeSubDomains: true, preload: false },
    }),
  );
  app.use(noStore);
  // Keep the exact bytes of the body: HubSpot signs those, and re-serialised JSON would not match.
  app.use(
    express.json({
      limit: '100kb',
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = buf;
      },
    }),
  );
  app.use(cookieParser());

  // Liveness: process is up. Readiness: the database answers.
  app.get('/healthz', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.get('/readyz', async (_req, res) => {
    try {
      await db.$queryRaw`SELECT 1`;
      res.json({ status: 'ready' });
    } catch (err) {
      logger.error({ err }, 'readiness check failed');
      res.status(503).json({ status: 'unavailable' });
    }
  });

  // Cookie-authenticated API. Signed server-to-server routes (HubSpot webhooks and
  // extension calls, Phase 7+) are mounted separately, outside the CSRF guard.
  const windowMs = deps.rateLimits?.windowMs ?? 60_000;
  const limiter = (limit: number) =>
    rateLimit({
      windowMs,
      limit,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: { error: { code: 'RATE_LIMITED', message: 'Too many requests, please slow down' } },
    });
  const api = Router();
  api.use(limiter(deps.rateLimits?.api ?? env.API_RATE_LIMIT_PER_MINUTE));
  api.use(csrfGuard([new URL(env.WEB_URL).origin, new URL(env.PUBLIC_API_URL).origin]));
  api.use(sessionMiddleware(deps));
  api.use('/auth', authRoutes(deps));
  api.use('/me', meRoutes(deps));
  api.use('/hubspot', hubspotCallbackRoutes(deps));

  const tenantRouter = Router({ mergeParams: true });
  tenantRouter.use(tenantAccess(deps));
  tenantRouter.use('/onboarding', onboardingRoutes(deps));
  tenantRouter.use('/dashboard', dashboardRoutes(deps));
  tenantRouter.use('/agents', agentsRoutes(deps));
  tenantRouter.use('/territories', territoriesRoutes(deps));
  tenantRouter.use('/hubspot', hubspotTenantRoutes(deps));
  tenantRouter.use('/reports', reportsRoutes(deps));
  tenantRouter.use('/leads', leadsRoutes(deps));
  tenantRouter.use('/visits', visitsRoutes(deps));
  tenantRouter.use('/follow-ups', followUpsRoutes(deps));
  api.use('/t/:tenantId', tenantRouter);

  // Signed calls from HubSpot UI extensions: no cookies, no CSRF guard, verified by signature.
  const hubspotLimiter = limiter(deps.rateLimits?.hubspot ?? env.HUBSPOT_RATE_LIMIT_PER_MINUTE);
  app.use('/api/v1/hubspot/extension', hubspotLimiter, extensionRoutes(deps));
  app.use('/api/v1/hubspot/webhooks', hubspotLimiter, webhookRoutes(deps));
  app.use('/api/v1', api);
  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Not found' } });
  });
  app.use(errorHandler(logger));
  return app;
}

import express from 'express';
import helmet from 'helmet';

/** Builds the Express app. Kept separate from server.ts so tests can mount it without a port. */
export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());

  // Liveness: process is up. Readiness (DB/Redis checks) is added in Phase 2.
  app.get('/healthz', (_req, res) => {
    res.json({ status: 'ok' });
  });

  return app;
}

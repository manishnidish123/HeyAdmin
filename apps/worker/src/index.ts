import { Redis } from 'ioredis';
import { pino } from 'pino';
import { parseEnv } from '@hey-agent/config';
import { createDatabase } from '@hey-agent/database';
import { createHubSpotServices } from '@hey-agent/hubspot-client';
import {
  createBullQueue,
  createSyncWorker,
  createWebhookWorker,
  startReconciler,
  HubSpotContacts,
  RedisRateLimiter,
  startSweeper,
} from '@hey-agent/sync';

const env = parseEnv();
const logger = pino({
  level: env.NODE_ENV === 'production' ? 'info' : 'debug',
  redact: {
    paths: ['*.access_token', '*.refresh_token', '*.client_secret', '*.token'],
    censor: '[redacted]',
  },
});

// Restricted role, so row-level security applies to everything the worker does.
const db = createDatabase(env.APP_DATABASE_URL, { poolMax: env.DB_POOL_MAX });
const hubspot = createHubSpotServices(env, db);

// BullMQ requires maxRetriesPerRequest: null on its connections.
const connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
connection.on('ready', () => logger.info('worker connected to redis'));
connection.on('error', (err) => logger.error({ err: err.message }, 'redis error'));

const queue = createBullQueue(connection);
if (!hubspot)
  logger.warn(
    'HubSpot is not configured (client ID/secret, TOKEN_ENCRYPTION_KEYS): connected to Redis, but not processing sync jobs',
  );
const worker = hubspot
  ? createSyncWorker(
      connection,
      {
        db,
        tokens: hubspot.tokens,
        api: new HubSpotContacts({ baseUrl: env.HUBSPOT_API_BASE_URL }),
        limiter: new RedisRateLimiter(connection),
        logger,
        readyPortals: new Set(),
      },
      queue,
    )
  : null;
const webhookWorker = createWebhookWorker(connection, { db, logger });
const stopSweeper = hubspot ? startSweeper(db, queue, logger) : () => {};
// HubSpot sends no uninstall event to project apps: check each connection's token periodically.
const stopReconciler = hubspot ? startReconciler({ db, tokens: hubspot.tokens, logger }) : () => {};
if (worker) logger.info('hubspot sync worker started');

// Graceful shutdown: finish the jobs in flight, then close connections.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    logger.info({ signal }, 'shutting down');
    stopSweeper();
    stopReconciler();
    await webhookWorker.close();
    await worker?.close();
    await queue.close();
    await connection.quit();
    await db.$disconnect();
    process.exit(0);
  });
}

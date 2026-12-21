import { Redis } from 'ioredis';
import { pino } from 'pino';
import { parseEnv } from '@hey-agent/config';
import { createDatabase } from '@hey-agent/database';
import { createBullQueue } from '@hey-agent/sync';
import { createApp } from './app';
import { createEmailProvider } from './email/providers';

const env = parseEnv();
const logger = pino({
  level: env.NODE_ENV === 'production' ? 'info' : 'debug',
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      '*.password',
      '*.token',
      '*.access_token',
      '*.refresh_token',
      '*.client_secret',
      '*.code',
      '*.claim',
    ],
    censor: '[redacted]',
  },
});

// The API connects as the restricted role so row-level security always applies.
const db = createDatabase(env.APP_DATABASE_URL);
// Queue for HubSpot sync jobs. If Redis is down, saved jobs wait in the database for the worker's sweep.
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null, enableOfflineQueue: false });
redis.on('error', (err) => logger.warn({ err: err.message }, 'redis error'));
const syncQueue = createBullQueue(redis);
const app = createApp({ db, env, logger, email: createEmailProvider(env, logger), syncQueue });

const server = app.listen(env.API_PORT, () => {
  logger.info({ port: env.API_PORT, publicUrl: env.PUBLIC_API_URL }, 'api listening');
});

// Graceful shutdown: stop accepting connections, let in-flight requests finish, close the pool.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    logger.info({ signal }, 'shutting down');
    server.close(() => {
      void Promise.all([syncQueue.close(), db.$disconnect()]).finally(() => process.exit(0));
    });
  });
}

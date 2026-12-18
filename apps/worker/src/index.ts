import { Redis } from 'ioredis';
import { pino } from 'pino';
import { parseEnv } from '@hey-agent/config';

const env = parseEnv();
const logger = pino({ level: env.NODE_ENV === 'production' ? 'info' : 'debug' });

// BullMQ requires maxRetriesPerRequest: null on its connections.
const connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });

connection.on('ready', () => logger.info('worker connected to redis (queues added in Phase 8)'));
connection.on('error', (err) => logger.error({ err: err.message }, 'redis error'));

// Graceful shutdown: workers will be closed here once they exist.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    logger.info({ signal }, 'shutting down');
    await connection.quit();
    process.exit(0);
  });
}

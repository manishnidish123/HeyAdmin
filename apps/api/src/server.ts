import { pino } from 'pino';
import { parseEnv } from '@hey-agent/config';
import { createApp } from './app';

const env = parseEnv();
const logger = pino({
  level: env.NODE_ENV === 'production' ? 'info' : 'debug',
  redact: ['req.headers.authorization', 'req.headers.cookie', '*.access_token', '*.refresh_token'],
});

const server = createApp().listen(env.API_PORT, () => {
  logger.info({ port: env.API_PORT, publicUrl: env.PUBLIC_API_URL }, 'api listening');
});

// Graceful shutdown: stop accepting connections, let in-flight requests finish.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    logger.info({ signal }, 'shutting down');
    server.close(() => process.exit(0));
  });
}

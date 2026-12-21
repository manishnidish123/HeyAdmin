import { z } from 'zod';

/** Server environment schema. Fails fast at startup if anything is missing or malformed. */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().positive().default(3003),
  PUBLIC_API_URL: z.url(),
  WEB_URL: z.url().default('http://localhost:5173'),
  /** Restricted role (heyagent_app). The owner URL is only used by migration tooling. */
  APP_DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  /** Number of reverse-proxy hops in front of the API (ngrok, load balancer). 0 = none. */
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  SESSION_TTL_DAYS: z.coerce.number().int().positive().default(14),
  EMAIL_PROVIDER: z.enum(['smtp', 'console']).default('smtp'),
  EMAIL_FROM: z.string().default('Hey! Agent <no-reply@heyagent.local>'),
  SMTP_HOST: z.string().default('localhost'),
  SMTP_PORT: z.coerce.number().int().default(1025),
  HUBSPOT_CLIENT_ID: z.string().default(''),
  HUBSPOT_CLIENT_SECRET: z.string().default(''),
  /** Overridable so tests can point at a fake HubSpot. Never set these to anything else in production. */
  HUBSPOT_API_BASE_URL: z.url().default('https://api.hubapi.com'),
  HUBSPOT_APP_BASE_URL: z.url().default('https://app.hubspot.com'),
  /**
   * Token encryption keyring: comma-separated `id:base64(32 bytes)`, newest first. The first key
   * encrypts; all keys can decrypt (rotation). Generate with: openssl rand -base64 32
   */
  TOKEN_ENCRYPTION_KEYS: z.string().default(''),
});

export type Env = z.infer<typeof envSchema>;

/** Parses and validates an environment object (defaults to process.env). */
export function parseEnv(source: Record<string, string | undefined> = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment: ${issues}`);
  }
  return result.data;
}

import { z } from 'zod';

/** URLs are joined with paths like `${WEB_URL}/login`; a trailing slash would produce `//`. */
const stripTrailingSlash = (url: string) => url.replace(/\/+$/, '');

/** Server environment schema. Fails fast at startup if anything is missing or malformed. */
const envObject = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().positive().default(3003),
  PUBLIC_API_URL: z.url().transform(stripTrailingSlash),
  WEB_URL: z.url().default('http://localhost:5173').transform(stripTrailingSlash),
  /** Restricted role (heyagent_app). The owner URL is only used by migration tooling. */
  APP_DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  /** Number of reverse-proxy hops in front of the API (ngrok, load balancer). 0 = none. */
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  SESSION_TTL_DAYS: z.coerce.number().int().positive().default(14),
  EMAIL_PROVIDER: z.enum(['smtp', 'gmail', 'console']).default('smtp'),
  /** With the gmail provider this must be the authorised Gmail address (or a verified send-as alias). */
  EMAIL_FROM: z.string().default('Hey! Agent <no-reply@heyagent.local>'),
  /** Gmail API OAuth client + refresh token for the sending mailbox (EMAIL_PROVIDER=gmail). */
  GMAIL_CLIENT_ID: z.string().default(''),
  GMAIL_CLIENT_SECRET: z.string().default(''),
  GMAIL_REFRESH_TOKEN: z.string().default(''),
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
  /** Max Postgres connections per process (api and worker each). Keep total below the server limit. */
  DB_POOL_MAX: z.coerce.number().int().min(1).max(200).default(10),
  /** Per-IP request budget for the whole cookie API (auth endpoints have their own, stricter limit). */
  API_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(600),
  /** Per-IP budget for signed HubSpot calls (webhooks, UI extensions). HubSpot batches, so keep it high. */
  HUBSPOT_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(3000),
});

/** Production must not start with settings that silently weaken security. */
const envSchema = envObject.superRefine((env, ctx) => {
  const fail = (path: string, message: string) =>
    ctx.addIssue({ code: 'custom', path: [path], message });
  if (env.EMAIL_PROVIDER === 'gmail') {
    for (const key of ['GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET', 'GMAIL_REFRESH_TOKEN'] as const)
      if (!env[key]) fail(key, 'required when EMAIL_PROVIDER=gmail');
  }
  if (env.NODE_ENV !== 'production') return;
  if (new URL(env.PUBLIC_API_URL).protocol !== 'https:')
    fail('PUBLIC_API_URL', 'must be https in production');
  if (new URL(env.WEB_URL).protocol !== 'https:') fail('WEB_URL', 'must be https in production');
  if (env.HUBSPOT_CLIENT_ID && !env.HUBSPOT_CLIENT_SECRET)
    fail('HUBSPOT_CLIENT_SECRET', 'required when HUBSPOT_CLIENT_ID is set');
  if (env.HUBSPOT_CLIENT_ID && !env.TOKEN_ENCRYPTION_KEYS)
    fail('TOKEN_ENCRYPTION_KEYS', 'required in production when HubSpot is configured');
  if (env.EMAIL_PROVIDER === 'console')
    fail(
      'EMAIL_PROVIDER',
      'console provider would print tokens to logs; not allowed in production',
    );
  if (env.TRUST_PROXY < 1)
    fail(
      'TRUST_PROXY',
      'set to the number of proxies in front of the API (>=1) so rate limits see client IPs',
    );
});

export type Env = z.infer<typeof envObject>;

/** Parses and validates an environment object (defaults to process.env). */
export function parseEnv(source: Record<string, string | undefined> = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment: ${issues}`);
  }
  return result.data;
}

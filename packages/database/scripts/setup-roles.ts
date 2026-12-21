import { config } from 'dotenv';
import pg from 'pg';

config({ path: '../../.env', quiet: true });

/**
 * Gives the restricted application role (created NOLOGIN by the RLS migration) a login and
 * password taken from APP_DATABASE_URL. Run after `prisma migrate deploy`; idempotent.
 */
async function main(): Promise<void> {
  const ownerUrl = process.env.DATABASE_URL;
  const appUrl = process.env.APP_DATABASE_URL;
  if (!ownerUrl || !appUrl) throw new Error('DATABASE_URL and APP_DATABASE_URL must be set');

  const app = new URL(appUrl);
  if (app.username !== 'heyagent_app')
    throw new Error('APP_DATABASE_URL must use user heyagent_app');
  const password = decodeURIComponent(app.password);
  if (!password) throw new Error('APP_DATABASE_URL must include a password');

  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    // format(%L) quotes the password safely; ALTER ROLE cannot take bind parameters.
    const { rows } = await client.query<{ sql: string }>(
      `SELECT format('ALTER ROLE heyagent_app LOGIN PASSWORD %L', $1::text) AS sql`,
      [password],
    );
    await client.query(rows[0]!.sql);
    console.log('heyagent_app role is ready');
  } finally {
    await client.end();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});

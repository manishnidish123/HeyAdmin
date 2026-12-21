import { execSync } from 'node:child_process';
import pg from 'pg';
import { testDbUrls } from './db-urls';

/**
 * Recreates the test database from scratch and applies every migration, so each run also
 * proves the migrations (including RLS) apply cleanly to an empty database.
 */
export default async function setup(): Promise<void> {
  const { adminUrl, ownerUrl, appPassword, database } = testDbUrls();

  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${database}`);
  } finally {
    await admin.end();
  }

  execSync('pnpm --filter @hey-agent/database exec prisma migrate deploy', {
    env: { ...process.env, DATABASE_URL: ownerUrl },
    stdio: 'pipe',
  });

  const owner = new pg.Client({ connectionString: ownerUrl });
  await owner.connect();
  try {
    const { rows } = await owner.query<{ sql: string }>(
      `SELECT format('ALTER ROLE heyagent_app LOGIN PASSWORD %L', $1::text) AS sql`,
      [appPassword],
    );
    await owner.query(rows[0]!.sql);
  } finally {
    await owner.end();
  }
}

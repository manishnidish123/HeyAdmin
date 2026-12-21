import { config } from 'dotenv';
import { resolve } from 'node:path';

// Local runs read the repo .env; CI provides real environment variables (never overridden).
config({ path: resolve(import.meta.dirname, '../.env'), quiet: true });

const TEST_DB = 'heyagent_test';

function withDatabase(url: string, database: string): string {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
}

/** Connection strings for the throwaway integration-test database. */
export function testDbUrls() {
  const owner = process.env.DATABASE_URL;
  const app = process.env.APP_DATABASE_URL;
  if (!owner || !app)
    throw new Error('DATABASE_URL and APP_DATABASE_URL must be set to run integration tests');
  return {
    /** Superuser/owner: used only for seeding and inspection (bypasses row-level security). */
    ownerUrl: withDatabase(owner, TEST_DB),
    /** Restricted role: what the application uses. Row-level security applies. */
    appUrl: withDatabase(app, TEST_DB),
    /** Maintenance database used to create the test database. */
    adminUrl: withDatabase(owner, 'postgres'),
    appPassword: decodeURIComponent(new URL(app).password),
    database: TEST_DB,
  };
}

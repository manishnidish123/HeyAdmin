import { config } from 'dotenv';
import { defineConfig } from 'prisma/config';

// Load the repo-root .env (the Prisma CLI runs with cwd = packages/database).
config({ path: '../../.env', quiet: true });

// Migrations always run as the owner role (DATABASE_URL). The application connects as the
// restricted role (APP_DATABASE_URL) so that row-level security applies to it.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DATABASE_URL ?? '' },
});

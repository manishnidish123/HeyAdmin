import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests drive the real web app, API and database. Prerequisites (same as development):
 *   pnpm infra:up && pnpm db:setup        # Postgres, Redis, Mailpit (the verification email is read from Mailpit)
 * Then:  pnpm e2e
 * Locally set E2E_CHANNEL=chrome to use the installed Chrome (no browser download); CI installs Chromium.
 */
const WEB = 'http://localhost:5173';
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: WEB,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    ...(process.env.E2E_CHANNEL ? { channel: process.env.E2E_CHANNEL } : {}),
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      // Explicit env wins over .env, so these tests never talk to a tunnel or production-like config.
      command: 'pnpm --filter @hey-agent/api exec tsx --env-file=../../.env src/server.ts',
      url: 'http://localhost:3003/readyz',
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      env: {
        WEB_URL: WEB,
        PUBLIC_API_URL: process.env.PUBLIC_API_URL ?? 'https://api.e2e.example',
        TRUST_PROXY: '0',
        NODE_ENV: 'development',
        EMAIL_PROVIDER: 'smtp',
        SMTP_HOST: 'localhost',
        SMTP_PORT: '1025',
      },
    },
    {
      command: 'pnpm --filter @hey-agent/web dev',
      url: WEB,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
  ],
});

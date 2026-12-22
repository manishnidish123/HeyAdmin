import { randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';

export const PASSWORD = 'correct horse battery staple';
const MAILPIT = process.env.MAILPIT_URL ?? 'http://localhost:8025';

export const uniqueEmail = (prefix: string) => `${prefix}-${randomUUID().slice(0, 8)}@example.com`;

/** Reads the newest email sent to `address` from Mailpit and returns the link matching `pattern`. */
export async function linkFromEmail(address: string, pattern: RegExp): Promise<string> {
  for (let attempt = 0; attempt < 30; attempt++) {
    const list = (await (
      await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${address}`)}`)
    ).json()) as { messages?: { ID: string }[] };
    const id = list.messages?.[0]?.ID;
    if (id) {
      const msg = (await (await fetch(`${MAILPIT}/api/v1/message/${id}`)).json()) as {
        Text: string;
      };
      const match = msg.Text.match(pattern);
      if (match) return match[0];
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no email to ${address} matching ${pattern}`);
}

/** Registers a company, verifies the email through the real link, and signs in. */
export async function registerAndSignIn(page: Page, company: string, email: string) {
  await page.goto('/register');
  await page.getByLabel('Company name').fill(company);
  await page.getByLabel('Your name').fill('Ada Admin');
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();

  const link = await linkFromEmail(email, /https?:\/\/\S*verify-email\?token=[A-Za-z0-9_-]+/);
  await page.goto(new URL(link).pathname + new URL(link).search);
  await expect(page.getByText('Your email is verified')).toBeVisible();

  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('heading', { name: 'Company overview' })).toBeVisible();
}

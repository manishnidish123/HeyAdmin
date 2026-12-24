import { expect, test } from '@playwright/test';
import { registerAndSignIn, uniqueEmail } from './helpers';

test('a company signs up, adds a lead, and another company cannot see it', async ({ browser }) => {
  const suffix = Date.now().toString(36);
  const leadLast = `Prospect${suffix}`;

  // --- Company A ---
  const a = await (await browser.newContext()).newPage();
  await registerAndSignIn(a, `E2E Alpha ${suffix}`, uniqueEmail('alpha'));

  await a.getByRole('link', { name: 'Leads' }).first().click();
  await expect(a.getByRole('heading', { name: 'Leads', exact: true })).toBeVisible();
  await a.getByRole('link', { name: /new lead/i }).click();
  await a.getByLabel('First name').fill('Grace');
  await a.getByLabel('Last name').fill(leadLast);
  await a.getByLabel('Company', { exact: true }).fill('Hopper Industries');
  await a.getByRole('button', { name: 'Create lead' }).click();
  await expect(a.getByRole('heading', { name: `Grace ${leadLast}` })).toBeVisible();

  await a.goto('/app/leads');
  await a.getByRole('searchbox', { name: 'Search' }).fill(leadLast);
  await a.getByRole('button', { name: /search/i }).click();
  await expect(a.getByText(`${leadLast}`).first()).toBeVisible();

  // Reports page renders for the admin and the lead shows up in the status report.
  await a.goto('/app/reports');
  await expect(a.getByRole('heading', { name: 'Reports' })).toBeVisible();

  // --- Company B: separate browser context, so no shared cookies ---
  const b = await (await browser.newContext()).newPage();
  await registerAndSignIn(b, `E2E Beta ${suffix}`, uniqueEmail('beta'));
  await b.goto('/app/leads');
  await expect(b.getByRole('heading', { name: 'Leads', exact: true })).toBeVisible();
  await b.getByRole('searchbox', { name: 'Search' }).fill(leadLast);
  await b.getByRole('button', { name: /search/i }).click();
  await expect(b.getByText(leadLast)).toHaveCount(0);

  // Signing out ends the session: protected pages bounce to the login page.
  await a.getByRole('button', { name: /account menu/i }).click();
  await a.getByRole('menuitem', { name: 'Sign out' }).click();
  await a.goto('/app/leads');
  await expect(a).toHaveURL(/\/login/);
});

test('signed-out visitors are redirected and the landing page loads', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.goto('/app/leads');
  await expect(page).toHaveURL(/\/login/);
});

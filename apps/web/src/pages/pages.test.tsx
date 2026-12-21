import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { describe, expect, it } from 'vitest';
import { App } from '../App';
import { a11yViolations } from '../test/a11y';
import { mockApi, renderWithProviders } from '../test/render';

const TENANT = '0190a000-0000-7000-8000-000000000001';
const adminMe = {
  user: { id: 'u1', email: 'ada@example.com', name: 'Ada Admin', isPlatformAdmin: false },
  activeTenantId: TENANT,
  memberships: [
    { role: 'COMPANY_ADMIN', tenant: { id: TENANT, name: 'Acme', slug: 'acme', status: 'ACTIVE' } },
  ],
};
const dashboard = {
  scope: 'company',
  tenant: { id: TENANT, name: 'Acme' },
  counts: {
    agents: 2,
    pendingInvitations: 0,
    territories: 3,
    leads: 4,
    visitsThisWeek: 1,
    followUpsDue: 0,
  },
  leadsByStatus: { NEW: 3, WON: 1 },
  recentLeads: [
    {
      id: 'l1',
      name: 'Lee Lead',
      companyName: 'Initech',
      status: 'NEW',
      createdAt: '2026-12-01T00:00:00Z',
    },
  ],
  hubspot: { connected: false, portalId: null, failedSyncs: 0 },
};
const signedOut = { 'GET /me': { status: 401, body: { error: { code: 'UNAUTHORIZED' } } } };

describe('public pages', () => {
  it.each([
    ['/', 'Your field team. Your territories. Your leads. All connected.'],
    ['/login', 'Sign in'],
    ['/register', 'Create your company account'],
    ['/forgot-password', 'Reset your password'],
  ])('%s renders with one h1 and no a11y violations', async (route, heading) => {
    mockApi(signedOut);
    const { container } = renderWithProviders(<App />, route);
    expect(await screen.findByRole('heading', { level: 1, name: heading })).toBeInTheDocument();
    expect(await a11yViolations(container)).toEqual([]);
  });
});

describe('login form', () => {
  it('shows field errors without calling the API when input is invalid', async () => {
    const calls = mockApi(signedOut);
    renderWithProviders(<App />, '/login');
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    expect(await screen.findAllByText(/./, { selector: 'p[id$="-error"]' })).not.toHaveLength(0);
    expect(calls.some((c) => c.path === '/auth/login')).toBe(false);
    expect(screen.getByLabelText('Email')).toHaveAttribute('aria-invalid', 'true');
  });

  it('posts credentials with the CSRF header and shows server errors', async () => {
    const calls = mockApi({
      ...signedOut,
      'POST /auth/login': {
        status: 401,
        body: { error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' } },
      },
    });
    renderWithProviders(<App />, '/login');
    await userEvent.type(await screen.findByLabelText('Email'), 'ada@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'wrong-password');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid email or password');
    const login = calls.find((c) => c.path === '/auth/login');
    expect(login?.headers.get('x-heyagent-csrf')).toBe('1');
    expect(login?.body).toEqual({ email: 'ada@example.com', password: 'wrong-password' });
  });
});

describe('register form', () => {
  it('shows the neutral check-your-email message after submit', async () => {
    mockApi({ ...signedOut, 'POST /auth/register': { status: 202, body: { message: 'ok' } } });
    renderWithProviders(<App />, '/register');
    await userEvent.type(await screen.findByLabelText('Company name'), 'Acme');
    await userEvent.type(screen.getByLabelText('Your name'), 'Ada');
    await userEvent.type(screen.getByLabelText('Work email'), 'ada@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'correct horse battery');
    await userEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByRole('heading', { name: 'Check your email' })).toBeInTheDocument();
  });

  it('rejects a short password client-side', async () => {
    const calls = mockApi(signedOut);
    renderWithProviders(<App />, '/register');
    await userEvent.type(await screen.findByLabelText('Password'), 'short');
    await userEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(
      await screen.findByText(/at least 12 characters/i, { selector: 'p[id$="-error"]' }),
    ).toBeInTheDocument();
    expect(calls.some((c) => c.path === '/auth/register')).toBe(false);
  });
});

describe('protected app', () => {
  it('redirects signed-out visitors to /login', async () => {
    mockApi(signedOut);
    renderWithProviders(
      <Routes>
        <Route path="*" element={<App />} />
      </Routes>,
      '/app',
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument();
  });

  it('shows the admin dashboard with real figures, accessible markup', async () => {
    mockApi({
      'GET /me': { body: adminMe },
      [`GET /t/${TENANT}/dashboard`]: { body: dashboard },
      [`GET /t/${TENANT}/onboarding`]: {
        body: {
          steps: [
            { step: 'company_profile', done: false },
            { step: 'add_agents', done: false },
          ],
        },
      },
    });
    const { container } = renderWithProviders(<App />, '/app');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Company overview' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Field agents')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Skip to main content' })).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Most recently added leads' })).toBeInTheDocument();
    // add_agents is derived as done because agents exist
    await waitFor(() =>
      expect(screen.getByText('1 of 2 steps complete', { exact: false })).toBeInTheDocument(),
    );
    expect(await a11yViolations(container)).toEqual([]);
  });

  it('hides staffing figures and the Agents nav item for field agents', async () => {
    mockApi({
      'GET /me': {
        body: { ...adminMe, memberships: [{ ...adminMe.memberships[0], role: 'FIELD_AGENT' }] },
      },
      [`GET /t/${TENANT}/dashboard`]: {
        body: {
          ...dashboard,
          scope: 'self',
          counts: { ...dashboard.counts, agents: null, territories: null },
        },
      },
    });
    renderWithProviders(<App />, '/app');
    expect(await screen.findByRole('heading', { level: 1, name: 'My work' })).toBeInTheDocument();
    expect(screen.queryByText('Field agents')).not.toBeInTheDocument();
    expect(screen.queryByText('Agents')).not.toBeInTheDocument();
    expect(screen.getByText('Follow-ups due')).toBeInTheDocument();
  });

  it('shows an error with retry when the dashboard fails to load', async () => {
    mockApi({
      'GET /me': { body: adminMe },
      [`GET /t/${TENANT}/dashboard`]: { status: 500, body: { error: { code: 'INTERNAL' } } },
    });
    renderWithProviders(<App />, '/app');
    expect(await screen.findByRole('alert')).toHaveTextContent('could not load the dashboard');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});

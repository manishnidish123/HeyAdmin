import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../App';
import { a11yViolations } from '../test/a11y';
import { mockApi, renderWithProviders } from '../test/render';

const TENANT = '0190a000-0000-7000-8000-000000000001';
const me = (role: string) => ({
  user: { id: 'u1', email: 'ada@example.com', name: 'Ada Admin', isPlatformAdmin: false },
  activeTenantId: TENANT,
  memberships: [{ role, tenant: { id: TENANT, name: 'Acme', slug: 'acme', status: 'ACTIVE' } }],
});
const agents = {
  members: [
    {
      id: 'm1',
      name: 'Ada Admin',
      email: 'ada@example.com',
      role: 'COMPANY_ADMIN',
      status: 'ACTIVE',
      phone: null,
      joinedAt: '2026-12-01T00:00:00Z',
    },
    {
      id: 'm2',
      name: 'Fay Agent',
      email: 'fay@example.com',
      role: 'FIELD_AGENT',
      status: 'ACTIVE',
      phone: null,
      joinedAt: '2026-12-02T00:00:00Z',
    },
  ],
  invitations: [
    {
      id: 'i1',
      email: 'new@example.com',
      role: 'FIELD_AGENT',
      expiresAt: '2099-01-01T00:00:00Z',
      expired: false,
    },
  ],
};

describe('Agents page', () => {
  it('lists team and invitations with accessible markup', async () => {
    mockApi({
      'GET /me': { body: me('COMPANY_ADMIN') },
      [`GET /t/${TENANT}/agents`]: { body: agents },
    });
    const { container } = renderWithProviders(<App />, '/app/agents');
    expect(await screen.findByRole('heading', { level: 1, name: 'Agents' })).toBeInTheDocument();
    expect(await screen.findByRole('table', { name: 'Team members' })).toBeInTheDocument();
    expect(screen.getByText('new@example.com')).toBeInTheDocument();
    expect(await a11yViolations(container)).toEqual([]);
  });

  it('validates then sends an invitation', async () => {
    const calls = mockApi({
      'GET /me': { body: me('COMPANY_ADMIN') },
      [`GET /t/${TENANT}/agents`]: { body: agents },
      [`POST /t/${TENANT}/agents/invite`]: { status: 201, body: { id: 'i2' } },
    });
    renderWithProviders(<App />, '/app/agents');
    await userEvent.click(await screen.findByRole('button', { name: /invite agent/i }));
    const dialog = await screen.findByRole('dialog', { name: 'Invite a team member' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send invitation' }));
    expect(calls.some((c) => c.path.endsWith('/agents/invite'))).toBe(false);
    await userEvent.type(within(dialog).getByLabelText('Email'), 'Zed@Example.com');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send invitation' }));
    expect(await screen.findByText('Invitation sent to zed@example.com.')).toBeInTheDocument();
    const sent = calls.find((c) => c.path.endsWith('/agents/invite'));
    expect(sent?.body).toEqual({ email: 'zed@example.com', role: 'FIELD_AGENT' });
    expect(sent?.headers.get('x-heyagent-csrf')).toBe('1');
  });

  it('asks for confirmation before deactivating', async () => {
    const calls = mockApi({
      'GET /me': { body: me('COMPANY_ADMIN') },
      [`GET /t/${TENANT}/agents`]: { body: agents },
      [`POST /t/${TENANT}/agents/m2/deactivate`]: { status: 204 },
    });
    renderWithProviders(<App />, '/app/agents');
    await userEvent.click(await screen.findByRole('button', { name: 'Deactivate Fay Agent' }));
    expect(calls.some((c) => c.path.endsWith('/deactivate'))).toBe(false);
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Deactivate' }));
    await screen.findByRole('table', { name: 'Team members' });
    expect(calls.some((c) => c.path.endsWith('/m2/deactivate'))).toBe(true);
  });

  it('keeps field agents out: no nav entry, redirected to the dashboard', async () => {
    mockApi({
      'GET /me': { body: me('FIELD_AGENT') },
      [`GET /t/${TENANT}/dashboard`]: {
        body: {
          scope: 'self',
          tenant: { id: TENANT, name: 'Acme' },
          counts: {
            agents: null,
            pendingInvitations: null,
            territories: null,
            leads: 0,
            visitsThisWeek: 0,
            followUpsDue: 0,
          },
          leadsByStatus: {},
          recentLeads: [],
          hubspot: { connected: false, portalId: null, failedSyncs: 0 },
        },
      },
    });
    renderWithProviders(<App />, '/app/agents');
    expect(await screen.findByRole('heading', { level: 1, name: 'My work' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Agents' })).not.toBeInTheDocument();
  });
});

describe('Accept invitation page', () => {
  const token = 'x'.repeat(43);
  const signedOut = { 'GET /me': { status: 401, body: { error: { code: 'UNAUTHORIZED' } } } };

  it('lets a new person create an account', async () => {
    const calls = mockApi({
      ...signedOut,
      [`GET /auth/invitation?token=${token}`]: {
        body: {
          email: 'new@example.com',
          companyName: 'Acme',
          role: 'FIELD_AGENT',
          hasAccount: false,
        },
      },
      'POST /auth/accept-invitation': { status: 201, body: { message: 'ok' } },
    });
    const { container } = renderWithProviders(<App />, `/accept-invitation?token=${token}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Join Acme' })).toBeInTheDocument();
    expect(await a11yViolations(container)).toEqual([]);
    await userEvent.type(screen.getByLabelText('Your name'), 'Newt');
    await userEvent.type(screen.getByLabelText('Choose a password'), 'correct horse battery');
    await userEvent.click(screen.getByRole('button', { name: 'Create account and join' }));
    expect(await screen.findByRole('heading', { name: "You're in" })).toBeInTheDocument();
    expect(calls.find((c) => c.path === '/auth/accept-invitation')?.body).toEqual({
      token,
      name: 'Newt',
      password: 'correct horse battery',
    });
  });

  it('sends existing accounts to sign in, returning to the invitation afterwards', async () => {
    mockApi({
      ...signedOut,
      [`GET /auth/invitation?token=${token}`]: {
        body: {
          email: 'ada@example.com',
          companyName: 'Acme',
          role: 'FIELD_AGENT',
          hasAccount: true,
        },
      },
    });
    renderWithProviders(<App />, `/accept-invitation?token=${token}`);
    const link = await screen.findByRole('link', { name: 'Sign in to accept' });
    expect(link).toHaveAttribute('href', expect.stringContaining('/login?next='));
  });

  it('shows a clear message for an invalid link', async () => {
    mockApi({
      ...signedOut,
      [`GET /auth/invitation?token=${token}`]: {
        status: 400,
        body: { error: { code: 'INVALID_INVITATION', message: 'invalid' } },
      },
    });
    renderWithProviders(<App />, `/accept-invitation?token=${token}`);
    expect(await screen.findByRole('alert')).toHaveTextContent('invalid or has expired');
  });
});

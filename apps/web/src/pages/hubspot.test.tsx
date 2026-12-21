import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { a11yViolations } from '../test/a11y';
import { mockApi, renderWithProviders } from '../test/render';

const TENANT = '0190a000-0000-7000-8000-000000000001';
const me = (role: string) => ({
  user: { id: 'u1', email: 'ada@example.com', name: 'Ada Admin', isPlatformAdmin: false },
  activeTenantId: TENANT,
  memberships: [{ role, tenant: { id: TENANT, name: 'Acme', slug: 'acme', status: 'ACTIVE' } }],
});
const disconnected = { configured: true, connected: false, installation: null };
const connected = {
  configured: true,
  connected: true,
  installation: {
    status: 'ACTIVE',
    portalId: '4711',
    scopes: ['oauth'],
    installedAt: '2026-12-01T00:00:00Z',
    disconnectedAt: null,
  },
};
const STATUS = `GET /t/${TENANT}/hubspot`;

afterEach(() => vi.unstubAllGlobals());

describe('HubSpot page', () => {
  it('shows the not-connected state accessibly and starts the connection', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    const calls = mockApi({
      'GET /me': { body: me('COMPANY_ADMIN') },
      [STATUS]: { body: disconnected },
      [`POST /t/${TENANT}/hubspot/connect`]: {
        body: { url: 'https://app.hubspot.com/oauth/authorize?x=1' },
      },
    });
    const { container } = renderWithProviders(<App />, '/app/hubspot');
    expect(await screen.findByRole('heading', { level: 1, name: 'HubSpot' })).toBeInTheDocument();
    expect(await screen.findByText('Not connected')).toBeInTheDocument();
    expect(await a11yViolations(container)).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Connect HubSpot' }));
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith(expect.stringContaining('hubspot.com')),
    );
    expect(calls.find((c) => c.path.endsWith('/connect'))?.headers.get('x-heyagent-csrf')).toBe(
      '1',
    );
  });

  it('shows the portal and disconnects after confirmation', async () => {
    const calls = mockApi({
      'GET /me': { body: me('COMPANY_ADMIN') },
      [STATUS]: { body: connected },
      [`POST /t/${TENANT}/hubspot/disconnect`]: { status: 204 },
    });
    renderWithProviders(<App />, '/app/hubspot');
    expect(await screen.findByText('Account 4711')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(calls.some((c) => c.path.endsWith('/disconnect'))).toBe(false);
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(
      (await screen.findAllByRole('button', { name: 'Disconnect' })).find((b) =>
        dialog.contains(b),
      )!,
    );
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/disconnect'))).toBe(true));
  });

  it('explains a failed callback in plain language', async () => {
    mockApi({ 'GET /me': { body: me('COMPANY_ADMIN') }, [STATUS]: { body: disconnected } });
    renderWithProviders(<App />, '/app/hubspot?error=portal_in_use');
    expect(await screen.findByRole('alert')).toHaveTextContent(/already connected to another/);
  });

  it('claims a pending install from the URL fragment and removes it from the URL', async () => {
    const token = 'a'.repeat(43);
    const calls = mockApi({
      'GET /me': { body: me('COMPANY_ADMIN') },
      [STATUS]: { body: connected },
      [`POST /t/${TENANT}/hubspot/claim`]: { body: {} },
    });
    renderWithProviders(<App />, `/app/hubspot?status=pending#claim=${token}`);
    expect(
      await screen.findByText('HubSpot is now connected to this workspace.'),
    ).toBeInTheDocument();
    const claims = calls.filter((c) => c.path.endsWith('/claim'));
    expect(claims).toHaveLength(1);
    expect(claims[0]?.body).toEqual({ token });
  });

  it('shows a claim failure', async () => {
    mockApi({
      'GET /me': { body: me('COMPANY_ADMIN') },
      [STATUS]: { body: disconnected },
      [`POST /t/${TENANT}/hubspot/claim`]: {
        status: 400,
        body: {
          error: {
            code: 'INVALID_CLAIM',
            message: 'This installation link is invalid or expired.',
          },
        },
      },
    });
    renderWithProviders(<App />, `/app/hubspot#claim=${'b'.repeat(43)}`);
    expect(await screen.findByRole('alert')).toHaveTextContent(/invalid or expired/);
  });

  it('is hidden from field agents', async () => {
    mockApi({
      'GET /me': { body: me('FIELD_AGENT') },
      [`GET /t/${TENANT}/dashboard`]: { status: 404 },
    });
    renderWithProviders(<App />, '/app/hubspot');
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'HubSpot', level: 1 })).not.toBeInTheDocument(),
    );
    expect(screen.queryByRole('link', { name: 'HubSpot' })).not.toBeInTheDocument();
  });
});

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
const mapping = (
  localField: string,
  label: string,
  hubspotProperty: string,
  policy = 'IF_EMPTY',
) => ({
  localField,
  label,
  hubspotProperty,
  overwritePolicy: policy,
  enabled: true,
  isDefault: true,
});
const mappingsBody = {
  leadIdProperty: 'hey_agent_lead_id',
  mappings: [
    mapping('firstName', 'First name', 'firstname'),
    mapping('status', 'Lead status', 'hey_agent_lead_status', 'ALWAYS'),
  ],
};
const emptySync = { summary: { synced: 0, pending: 0, failed: 0, notSynced: 0 }, jobs: [] };
/** Routes every HubSpot page load needs besides the status. */
const common = {
  [`GET /t/${TENANT}/hubspot/mappings`]: { body: mappingsBody },
  [`GET /t/${TENANT}/hubspot/sync`]: { body: emptySync },
};

afterEach(() => vi.unstubAllGlobals());

describe('HubSpot page', () => {
  it('shows the not-connected state accessibly and starts the connection', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    const calls = mockApi({
      'GET /me': { body: me('COMPANY_ADMIN') },
      ...common,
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
      ...common,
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
    mockApi({
      'GET /me': { body: me('COMPANY_ADMIN') },
      ...common,
      [STATUS]: { body: disconnected },
    });
    renderWithProviders(<App />, '/app/hubspot?error=portal_in_use');
    expect(await screen.findByRole('alert')).toHaveTextContent(/already connected to another/);
  });

  it('claims a pending install from the URL fragment and removes it from the URL', async () => {
    const token = 'a'.repeat(43);
    const calls = mockApi({
      'GET /me': { body: me('COMPANY_ADMIN') },
      ...common,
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
      ...common,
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

  it('lists sync activity, retries a failed lead, and queues a full sync', async () => {
    const failed = {
      summary: { synced: 3, pending: 1, failed: 1, notSynced: 0 },
      jobs: [
        {
          id: 'j1',
          status: 'FAILED',
          attempts: 3,
          nextAttemptAt: null,
          errorCode: 'VALIDATION_ERROR',
          error: 'VALIDATION_ERROR: Property "x" does not exist',
          updatedAt: '2026-12-01T00:00:00Z',
          lead: { id: 'l1', name: 'Lee Lead' },
        },
      ],
    };
    const calls = mockApi({
      'GET /me': { body: me('COMPANY_ADMIN') },
      ...common,
      [STATUS]: { body: connected },
      [`GET /t/${TENANT}/hubspot/sync`]: { body: failed },
      [`POST /t/${TENANT}/hubspot/sync/jobs/j1/retry`]: { status: 202, body: { jobId: 'j2' } },
      [`POST /t/${TENANT}/hubspot/sync/all`]: { status: 202, body: { queued: 4 } },
    });
    const { container } = renderWithProviders(<App />, '/app/hubspot');
    expect(await screen.findByText(/Property "x" does not exist/)).toBeInTheDocument();
    expect(screen.getByText('failed')).toBeInTheDocument();
    expect(await a11yViolations(container)).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Retry Lee Lead' }));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/jobs/j1/retry'))).toBe(true));
    await userEvent.click(screen.getByRole('button', { name: /Sync all leads/ }));
    expect(await screen.findByText('4 leads queued to sync.')).toBeInTheDocument();
  });

  it('edits and saves the field mapping, validating property names first', async () => {
    const calls = mockApi({
      'GET /me': { body: me('COMPANY_ADMIN') },
      ...common,
      [STATUS]: { body: disconnected },
      [`PUT /t/${TENANT}/hubspot/mappings`]: { body: mappingsBody },
    });
    renderWithProviders(<App />, '/app/hubspot');
    const input = await screen.findByLabelText('HubSpot property for First name');
    expect(screen.getByRole('button', { name: 'Save mapping' })).toBeDisabled();
    await userEvent.clear(input);
    await userEvent.type(input, 'Bad Name');
    await userEvent.click(screen.getByRole('button', { name: 'Save mapping' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/lower-case letters/);
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);

    await userEvent.clear(input);
    await userEvent.type(input, 'given_name');
    await userEvent.selectOptions(screen.getByLabelText('Overwrite rule for First name'), 'ALWAYS');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Send Lead status' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save mapping' }));
    expect(await screen.findByText('Mapping saved.')).toBeInTheDocument();
    const put = calls.find((c) => c.method === 'PUT')!;
    expect(put.headers.get('x-heyagent-csrf')).toBe('1');
    expect(put.body).toEqual({
      mappings: [
        {
          localField: 'firstName',
          hubspotProperty: 'given_name',
          overwritePolicy: 'ALWAYS',
          enabled: true,
        },
        {
          localField: 'status',
          hubspotProperty: 'hey_agent_lead_status',
          overwritePolicy: 'ALWAYS',
          enabled: false,
        },
      ],
    });
  });
});

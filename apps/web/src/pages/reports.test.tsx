import { screen, waitFor } from '@testing-library/react';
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
const report = (over: object = {}) => ({
  name: 'agent-leads',
  title: 'Leads by agent',
  columns: [
    { key: 'agent', label: 'Agent' },
    { key: 'NEW', label: 'New' },
    { key: 'total', label: 'Total' },
  ],
  rows: [
    { agent: 'Ann Agent', NEW: 2, total: 3 },
    { agent: 'Unassigned', NEW: 0, total: 1 },
  ],
  truncated: false,
  range: { from: null, to: null },
  ...over,
});
const base = `/t/${TENANT}/reports`;

describe('Reports page', () => {
  it('shows an accessible table and offers a CSV export link', async () => {
    mockApi({
      'GET /me': { body: me('COMPANY_ADMIN') },
      [`GET ${base}/agent-leads`]: { body: report() },
    });
    const { container } = renderWithProviders(<App />, '/app/reports');
    expect(await screen.findByRole('heading', { level: 1, name: 'Reports' })).toBeInTheDocument();
    expect(await screen.findByRole('table', { name: 'Leads by agent' })).toBeInTheDocument();
    expect(screen.getByRole('rowheader', { name: 'Ann Agent' })).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /Export CSV/ });
    expect(link).toHaveAttribute('href', `/api/v1${base}/agent-leads?format=csv`);
    expect(await a11yViolations(container)).toEqual([]);
  });

  it('switches report, sends the date range, and carries it into the export link', async () => {
    const calls = mockApi({
      'GET /me': { body: me('COMPANY_ADMIN') },
      [`GET ${base}/agent-leads`]: { body: report() },
      [`GET ${base}/visits?from=2026-12-01&to=2026-12-31`]: {
        body: report({
          name: 'visits',
          title: 'Visits by agent',
          columns: [
            { key: 'agent', label: 'Agent' },
            { key: 'visits', label: 'Visits' },
          ],
          rows: [{ agent: 'Ann Agent', visits: 7 }],
        }),
      },
    });
    renderWithProviders(<App />, '/app/reports');
    await screen.findByRole('table', { name: 'Leads by agent' });
    await userEvent.selectOptions(screen.getByLabelText('Report'), 'visits');
    await userEvent.type(screen.getByLabelText('From'), '2026-12-01');
    await userEvent.type(screen.getByLabelText('To'), '2026-12-31');
    expect(await screen.findByRole('table', { name: 'Visits by agent' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Export CSV/ })).toHaveAttribute(
      'href',
      `/api/v1${base}/visits?from=2026-12-01&to=2026-12-31&format=csv`,
    );
    expect(calls.some((c) => c.path.includes('visits?from=2026-12-01&to=2026-12-31'))).toBe(true);
  });

  it('hides the sync report from field agents, and handles empty results', async () => {
    mockApi({
      'GET /me': { body: me('FIELD_AGENT') },
      [`GET ${base}/agent-leads`]: { body: report({ rows: [] }) },
      [`GET /t/${TENANT}/dashboard`]: { status: 404 },
    });
    renderWithProviders(<App />, '/app/reports');
    expect(await screen.findByText('Nothing to show for this report yet.')).toBeInTheDocument();
    const options = screen.getAllByRole('option').map((o) => o.textContent);
    expect(options).not.toContain('HubSpot sync problems');
    expect(options).toContain('Open follow-ups');
  });

  it('warns about an impossible date range instead of calling the API', async () => {
    const calls = mockApi({
      'GET /me': { body: me('COMPANY_ADMIN') },
      [`GET ${base}/agent-leads`]: { body: report() },
    });
    renderWithProviders(<App />, '/app/reports');
    await screen.findByRole('table');
    const before = calls.length;
    await userEvent.type(screen.getByLabelText('From'), '2026-12-31');
    await userEvent.type(screen.getByLabelText('To'), '2026-12-01');
    expect(await screen.findByRole('alert')).toHaveTextContent(/must not be after/);
    await waitFor(() =>
      expect(
        calls.filter(
          (c) =>
            c.path.includes('to=2026-12-01&from') ||
            c.path.includes('from=2026-12-31&to=2026-12-01'),
        ),
      ).toHaveLength(0),
    );
    expect(calls.length).toBeGreaterThanOrEqual(before);
  });
});

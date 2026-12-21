import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../App';
import { a11yViolations } from '../test/a11y';
import { mockApi, renderWithProviders } from '../test/render';

const TENANT = '0190a000-0000-7000-8000-000000000001';
const LID = '0190a000-0000-7000-8000-0000000000bb';
const me = (role: string) => ({
  user: { id: 'u1', email: 'ada@example.com', name: 'Ada Admin', isPlatformAdmin: false },
  activeTenantId: TENANT,
  memberships: [{ role, tenant: { id: TENANT, name: 'Acme', slug: 'acme', status: 'ACTIVE' } }],
});
const lead = {
  id: LID,
  firstName: 'Lee',
  lastName: 'Lead',
  name: 'Lee Lead',
  email: 'lee@example.com',
  phone: '+1 555 010 0100',
  companyName: 'Initech',
  address: '1 Main St',
  city: 'Springfield',
  state: null,
  postalCode: null,
  country: null,
  status: 'QUALIFIED',
  source: 'referral',
  notes: 'Wants a demo',
  syncStatus: 'NOT_SYNCED',
  territory: { id: 't1', name: 'North Zone' },
  assignedTo: { id: 'm2', name: 'Fay Agent' },
  createdAt: '2026-12-01T10:00:00Z',
  updatedAt: '2026-12-01T10:00:00Z',
};
const team = {
  members: [
    {
      id: 'm2',
      name: 'Fay Agent',
      email: 'fay@example.com',
      role: 'FIELD_AGENT',
      status: 'ACTIVE',
      phone: null,
      joinedAt: '',
    },
  ],
  invitations: [],
};
const L = `/t/${TENANT}/leads`;
const common = {
  [`GET /t/${TENANT}/territories`]: { body: { territories: [] } },
  [`GET /t/${TENANT}/agents`]: { body: team },
};

describe('Leads list', () => {
  it('shows leads, links to details and passes accessibility checks', async () => {
    mockApi({
      'GET /me': { body: me('COMPANY_ADMIN') },
      ...common,
      [`GET ${L}`]: { body: { items: [lead], total: 1, page: 1, pageSize: 25 } },
    });
    const { container } = renderWithProviders(<App />, '/app/leads');
    const link = await screen.findByRole('link', { name: 'Lee Lead' });
    expect(link).toHaveAttribute('href', `/app/leads/${LID}`);
    expect(within(screen.getByRole('table')).getByText('Qualified')).toBeInTheDocument();
    expect(screen.getByRole('search')).toBeInTheDocument();
    expect(await a11yViolations(container)).toEqual([]);
  });

  it('sends search and filters to the API and offers pagination', async () => {
    const calls = mockApi({
      'GET /me': { body: me('COMPANY_ADMIN') },
      ...common,
      [`GET ${L}`]: { body: { items: [lead], total: 60, page: 1, pageSize: 25 } },
      [`GET ${L}?q=initech&status=WON`]: { body: { items: [], total: 0, page: 1, pageSize: 25 } },
      [`GET ${L}?q=initech`]: { body: { items: [lead], total: 1, page: 1, pageSize: 25 } },
    });
    renderWithProviders(<App />, '/app/leads');
    await screen.findByRole('link', { name: 'Lee Lead' });
    expect(screen.getByText('Page 1 of 3 · 60 leads')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Search'), 'initech');
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));
    await screen.findByText('Page 1 of 1', { exact: false }).catch(() => undefined);
    expect(calls.some((c) => c.path === `${L}?q=initech`)).toBe(true);
    await userEvent.selectOptions(screen.getByLabelText('Status'), 'WON');
    expect(await screen.findByText('No leads match these filters.')).toBeInTheDocument();
  });

  it('hides the agent filter from field agents', async () => {
    mockApi({
      'GET /me': { body: me('FIELD_AGENT') },
      ...common,
      [`GET ${L}`]: { body: { items: [], total: 0, page: 1, pageSize: 25 } },
    });
    renderWithProviders(<App />, '/app/leads');
    expect(await screen.findByText('No leads yet. Add your first one.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Agent')).not.toBeInTheDocument();
  });
});

describe('New lead', () => {
  it('validates required fields client-side without calling the API', async () => {
    const calls = mockApi({ 'GET /me': { body: me('COMPANY_ADMIN') }, ...common });
    renderWithProviders(<App />, '/app/leads/new');
    await userEvent.click(await screen.findByRole('button', { name: 'Create lead' }));
    expect(await screen.findAllByText(/./, { selector: 'p[id$="-error"]' })).not.toHaveLength(0);
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('shows duplicate candidates and creates anyway on request', async () => {
    const calls = mockApi({
      'GET /me': { body: me('COMPANY_ADMIN') },
      ...common,
      [`POST ${L}`]: {
        status: 409,
        body: {
          error: {
            code: 'DUPLICATE_LEAD',
            message: 'A lead with the same email or phone already exists',
            details: {
              candidates: [
                {
                  id: LID,
                  name: 'Lee Lead',
                  companyName: 'Initech',
                  status: 'NEW',
                  email: null,
                  phone: null,
                  assignedTo: null,
                  matchedOn: ['email'],
                  ownedByYou: false,
                },
              ],
            },
          },
        },
      },
      [`POST ${L}?force=true`]: { status: 201, body: lead },
      [`GET ${L}/${LID}`]: { body: lead },
      [`GET ${L}/${LID}/visits`]: { body: { visits: [] } },
    });
    renderWithProviders(<App />, '/app/leads/new');
    await userEvent.type(await screen.findByLabelText('First name'), 'Lee');
    await userEvent.type(screen.getByLabelText('Last name'), 'Lead');
    await userEvent.type(screen.getByLabelText('Email'), 'lee@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Create lead' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('matched on email');
    await userEvent.click(screen.getByRole('button', { name: 'Create it anyway' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Lee Lead' })).toBeInTheDocument();
    const forced = calls.find((c) => c.path === `${L}?force=true`);
    expect(forced?.body).toMatchObject({
      firstName: 'Lee',
      email: 'lee@example.com',
      status: 'NEW',
    });
  });
});

describe('Lead detail', () => {
  const routes = {
    'GET /me': { body: me('COMPANY_ADMIN') },
    ...common,
    [`GET ${L}/${LID}`]: { body: lead },
    [`GET ${L}/${LID}/visits`]: {
      body: {
        visits: [
          {
            id: 'v1',
            leadId: LID,
            visitedAt: '2026-12-02T10:00:00Z',
            outcome: 'Interested',
            notes: 'Liked the demo',
            nextFollowUpAt: '2026-12-09T10:00:00Z',
            by: { id: 'm2', name: 'Fay Agent' },
          },
        ],
      },
    },
  };

  it('shows details, visit history and admin controls, accessibly', async () => {
    mockApi(routes);
    const { container } = renderWithProviders(<App />, `/app/leads/${LID}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Lee Lead' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'lee@example.com' })).toHaveAttribute(
      'href',
      'mailto:lee@example.com',
    );
    expect(await screen.findByText('Liked the demo')).toBeInTheDocument();
    expect(await screen.findByLabelText('Assigned to')).toHaveValue('m2');
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument();
    expect(await a11yViolations(container)).toEqual([]);
  });

  it('updates the status and reassigns the lead', async () => {
    const calls = mockApi({
      ...routes,
      [`PATCH ${L}/${LID}`]: { body: { ...lead, status: 'WON' } },
      [`POST ${L}/${LID}/assign`]: { body: lead },
    });
    renderWithProviders(<App />, `/app/leads/${LID}`);
    await userEvent.selectOptions(await screen.findByLabelText('Status'), 'WON');
    expect(await screen.findByText('Status updated.')).toBeInTheDocument();
    await userEvent.selectOptions(await screen.findByLabelText('Assigned to'), '');
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ status: 'WON' });
    expect(calls.find((c) => c.path.endsWith('/assign'))?.body).toEqual({ memberId: null });
  });

  it('logs a visit with an outcome and a future follow-up, rejecting past follow-ups', async () => {
    const calls = mockApi({ ...routes, [`POST ${L}/${LID}/visits`]: { status: 201, body: {} } });
    renderWithProviders(<App />, `/app/leads/${LID}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Log visit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Log a visit' });
    await userEvent.selectOptions(within(dialog).getByLabelText('Outcome'), 'Meeting booked');
    const followUp = within(dialog).getByLabelText(/Follow up on/);
    await userEvent.type(followUp, '2020-01-01T09:00');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save visit' }));
    expect(
      await within(dialog).findByText('Choose a follow-up time in the future'),
    ).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);

    await userEvent.clear(followUp);
    await userEvent.type(followUp, '2099-01-01T09:00');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save visit' }));
    await screen.findByRole('heading', { level: 1, name: 'Lee Lead' });
    const posted = calls.find((c) => c.method === 'POST' && c.path.endsWith('/visits'));
    expect(posted?.body).toMatchObject({ outcome: 'Meeting booked', notes: null });
    expect(String((posted?.body as { nextFollowUpAt: string }).nextFollowUpAt)).toMatch(
      /^2099-01-01T/,
    );
  });

  it('gives field agents no delete or assignment controls', async () => {
    mockApi({ ...routes, 'GET /me': { body: me('FIELD_AGENT') } });
    renderWithProviders(<App />, `/app/leads/${LID}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Lee Lead' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Assigned to')).not.toBeInTheDocument();
    expect(screen.getByText('Assigned to you')).toBeInTheDocument();
  });

  it('explains a missing or inaccessible lead', async () => {
    mockApi({
      'GET /me': { body: me('FIELD_AGENT') },
      ...common,
      [`GET ${L}/${LID}`]: { status: 404, body: { error: { code: 'NOT_FOUND' } } },
    });
    renderWithProviders(<App />, `/app/leads/${LID}`);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'does not exist or you do not have access',
    );
  });
});

describe('Follow-ups', () => {
  it('lists follow-ups with overdue state and links to leads', async () => {
    mockApi({
      'GET /me': { body: me('COMPANY_ADMIN') },
      [`GET /t/${TENANT}/follow-ups`]: {
        body: {
          followUps: [
            {
              visitId: 'v1',
              leadId: LID,
              leadName: 'Lee Lead',
              companyName: 'Initech',
              assignedTo: 'Fay Agent',
              lastOutcome: 'Interested',
              dueAt: '2026-12-01T10:00:00Z',
              overdue: true,
            },
            {
              visitId: 'v2',
              leadId: 'l2',
              leadName: 'Pat Prospect',
              companyName: null,
              assignedTo: null,
              lastOutcome: null,
              dueAt: '2099-01-01T10:00:00Z',
              overdue: false,
            },
          ],
        },
      },
    });
    const { container } = renderWithProviders(<App />, '/app/follow-ups');
    expect(await screen.findByRole('link', { name: 'Lee Lead' })).toHaveAttribute(
      'href',
      `/app/leads/${LID}`,
    );
    expect(screen.getByText('Overdue')).toBeInTheDocument();
    expect(screen.getByText('Upcoming')).toBeInTheDocument();
    expect(await a11yViolations(container)).toEqual([]);
  });

  it('shows an empty state', async () => {
    mockApi({
      'GET /me': { body: me('FIELD_AGENT') },
      [`GET /t/${TENANT}/follow-ups`]: { body: { followUps: [] } },
    });
    renderWithProviders(<App />, '/app/follow-ups');
    expect(await screen.findByText(/Nothing to follow up/)).toBeInTheDocument();
  });
});

import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../App';
import { a11yViolations } from '../test/a11y';
import { mockApi, renderWithProviders } from '../test/render';

const TENANT = '0190a000-0000-7000-8000-000000000001';
const TID = '0190a000-0000-7000-8000-0000000000aa';
const me = (role: string) => ({
  user: { id: 'u1', email: 'ada@example.com', name: 'Ada Admin', isPlatformAdmin: false },
  activeTenantId: TENANT,
  memberships: [{ role, tenant: { id: TENANT, name: 'Acme', slug: 'acme', status: 'ACTIVE' } }],
});
const territory = {
  id: TID,
  name: 'North Zone',
  description: 'North of the river',
  centerLat: 51.5,
  centerLng: -0.12,
  radiusM: 5000,
  agentCount: 1,
  createdAt: '2026-12-01T00:00:00Z',
};
const detail = {
  ...territory,
  agents: [{ memberId: 'm2', name: 'Fay Agent', email: 'fay@example.com', status: 'ACTIVE' }],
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
    {
      id: 'm3',
      name: 'Gus Agent',
      email: 'gus@example.com',
      role: 'FIELD_AGENT',
      status: 'ACTIVE',
      phone: null,
      joinedAt: '',
    },
    {
      id: 'm4',
      name: 'Off Agent',
      email: 'off@example.com',
      role: 'FIELD_AGENT',
      status: 'DEACTIVATED',
      phone: null,
      joinedAt: '',
    },
  ],
  invitations: [],
};
const t = `/t/${TENANT}/territories`;

describe('Territories list', () => {
  it('shows admins every territory with agent counts, accessibly', async () => {
    mockApi({
      'GET /me': { body: me('COMPANY_ADMIN') },
      [`GET ${t}`]: { body: { territories: [territory] } },
    });
    const { container } = renderWithProviders(<App />, '/app/territories');
    const link = await screen.findByRole('link', { name: 'North Zone' });
    expect(link).toHaveAttribute('href', `/app/territories/${TID}`);
    expect(screen.getByText(/5\.0 km radius · 1 agent$/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /new territory/i })).toBeInTheDocument();
    expect(await a11yViolations(container)).toEqual([]);
  });

  it('shows field agents a read-only list and a helpful empty state', async () => {
    mockApi({
      'GET /me': { body: me('FIELD_AGENT') },
      [`GET ${t}`]: { body: { territories: [] } },
    });
    renderWithProviders(<App />, '/app/territories');
    expect(await screen.findByText(/not been assigned to a territory/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /new territory/i })).not.toBeInTheDocument();
  });

  it('validates the form (partial map area) and posts every field', async () => {
    const calls = mockApi({
      'GET /me': { body: me('COMPANY_ADMIN') },
      [`GET ${t}`]: { body: { territories: [] } },
      [`POST ${t}`]: { status: 201, body: territory },
    });
    renderWithProviders(<App />, '/app/territories');
    await userEvent.click(await screen.findByRole('button', { name: /new territory/i }));
    const dialog = await screen.findByRole('dialog', { name: 'New territory' });
    await userEvent.type(within(dialog).getByLabelText('Name'), 'North Zone');
    await userEvent.type(within(dialog).getByLabelText('Latitude'), '51.5');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText(/together, or none/)).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST' && c.path === t)).toBe(false);

    await userEvent.type(within(dialog).getByLabelText('Longitude'), '-0.12');
    await userEvent.type(within(dialog).getByLabelText('Radius (metres)'), '5000');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await screen.findByRole('link', { name: 'North Zone' }).catch(() => undefined);
    const post = calls.find((c) => c.method === 'POST' && c.path === t);
    expect(post?.body).toEqual({
      name: 'North Zone',
      description: null,
      centerLat: 51.5,
      centerLng: -0.12,
      radiusM: 5000,
    });
  });
});

describe('Territory detail', () => {
  const routes = {
    'GET /me': { body: me('COMPANY_ADMIN') },
    [`GET ${t}/${TID}`]: { body: detail },
    [`GET /t/${TENANT}/agents`]: { body: team },
  };

  it('lists assigned agents and offers only unassigned, active members', async () => {
    mockApi(routes);
    const { container } = renderWithProviders(<App />, `/app/territories/${TID}`);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'North Zone' }),
    ).toBeInTheDocument();
    expect(screen.getByText('fay@example.com')).toBeInTheDocument();
    const select = await screen.findByLabelText('Add an agent');
    const options = within(select)
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(options.join('|')).toContain('Gus Agent');
    expect(options.join('|')).not.toContain('Fay Agent');
    expect(options.join('|')).not.toContain('Off Agent');
    expect(await a11yViolations(container)).toEqual([]);
  });

  it('assigns and removes agents', async () => {
    const calls = mockApi({
      ...routes,
      [`POST ${t}/${TID}/agents`]: { status: 204 },
      [`DELETE ${t}/${TID}/agents/m2`]: { status: 204 },
    });
    renderWithProviders(<App />, `/app/territories/${TID}`);
    await userEvent.selectOptions(await screen.findByLabelText('Add an agent'), 'm3');
    await userEvent.click(screen.getByRole('button', { name: 'Assign' }));
    await userEvent.click(
      await screen.findByRole('button', { name: 'Remove Fay Agent from North Zone' }),
    );
    await screen.findByRole('heading', { level: 1, name: 'North Zone' });
    expect(calls.find((c) => c.method === 'POST' && c.path.endsWith('/agents'))?.body).toEqual({
      memberId: 'm3',
    });
    expect(calls.some((c) => c.method === 'DELETE' && c.path.endsWith('/agents/m2'))).toBe(true);
  });

  it('shows the server message when deletion is refused', async () => {
    mockApi({
      ...routes,
      [`DELETE ${t}/${TID}`]: {
        status: 409,
        body: {
          error: {
            code: 'TERRITORY_HAS_LEADS',
            message: 'This territory still has 3 active leads. Reassign them first.',
          },
        },
      },
    });
    renderWithProviders(<App />, `/app/territories/${TID}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete territory' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('still has 3 active leads');
  });

  it('hides management controls from field agents and does not request the team list', async () => {
    const calls = mockApi({
      'GET /me': { body: me('FIELD_AGENT') },
      [`GET ${t}/${TID}`]: { body: { ...detail, agents: [] } },
    });
    renderWithProviders(<App />, `/app/territories/${TID}`);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'North Zone' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    expect(screen.queryByText('Assigned agents')).not.toBeInTheDocument();
    expect(calls.some((c) => c.path.endsWith('/agents'))).toBe(false);
  });

  it('explains when a territory is not found', async () => {
    mockApi({
      'GET /me': { body: me('FIELD_AGENT') },
      [`GET ${t}/${TID}`]: {
        status: 404,
        body: { error: { code: 'NOT_FOUND', message: 'Not found' } },
      },
    });
    renderWithProviders(<App />, `/app/territories/${TID}`);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'does not exist or you do not have access',
    );
  });
});

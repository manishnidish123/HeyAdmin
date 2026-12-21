import { Plus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { Alert } from '../components/ui/alert';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardContent } from '../components/ui/card';
import { Field } from '../components/ui/field';
import { SelectField } from '../components/ui/select';
import { Skeleton } from '../components/ui/skeleton';
import { STATUS_LABEL, STATUS_OPTIONS, STATUS_TONE } from '../lib/lead-ui';
import {
  useAgents,
  useLeads,
  useTerritories,
  type LeadFilters,
  type Membership,
} from '../lib/queries';

export function LeadsPage({ membership }: { membership: Membership }) {
  const tenantId = membership.tenant.id;
  const isAdmin = membership.role === 'COMPANY_ADMIN';
  const [filters, setFilters] = useState<LeadFilters>({ page: 1 });
  const { data, isPending, isError, isFetching, refetch } = useLeads(tenantId, filters);
  const territories = useTerritories(tenantId);
  const team = useAgents(tenantId, isAdmin);

  const set = (patch: Partial<LeadFilters>) => setFilters((f) => ({ ...f, ...patch, page: 1 }));
  const onSearch = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    set({ q: String(new FormData(e.currentTarget).get('q') ?? '').trim() });
  };
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Leads</h1>
          <p className="text-sm text-muted-foreground">
            {isAdmin ? 'Every lead in your company.' : 'Leads assigned to you.'}
          </p>
        </div>
        <Button asChild>
          <Link to="/app/leads/new">
            <Plus aria-hidden className="size-4" /> New lead
          </Link>
        </Button>
      </div>

      <form role="search" onSubmit={onSearch} className="flex flex-wrap items-end gap-3">
        <div className="min-w-56 flex-1">
          <Field
            label="Search"
            name="q"
            type="search"
            placeholder="Name, company, email or phone"
          />
        </div>
        <SelectField
          label="Status"
          value={filters.status ?? ''}
          onChange={(e) => set({ status: e.target.value })}
        >
          <option value="">All statuses</option>
          {STATUS_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="Territory"
          value={filters.territoryId ?? ''}
          onChange={(e) => set({ territoryId: e.target.value })}
        >
          <option value="">All territories</option>
          {territories.data?.territories.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </SelectField>
        {isAdmin && (
          <SelectField
            label="Agent"
            value={filters.agentId ?? ''}
            onChange={(e) => set({ agentId: e.target.value })}
          >
            <option value="">All agents</option>
            {team.data?.members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </SelectField>
        )}
        <Button type="submit" variant="secondary">
          Search
        </Button>
      </form>

      {isPending && <Skeleton aria-busy="true" aria-label="Loading leads" className="h-48" />}
      {isError && (
        <Alert tone="danger">
          We could not load leads.{' '}
          <button className="underline" onClick={() => void refetch()}>
            Try again
          </button>
        </Alert>
      )}

      {data && data.items.length === 0 && (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            {filters.q || filters.status || filters.territoryId || filters.agentId
              ? 'No leads match these filters.'
              : 'No leads yet. Add your first one.'}
          </CardContent>
        </Card>
      )}

      {data && data.items.length > 0 && (
        <Card>
          <CardContent className="overflow-x-auto p-0">
            <table className="w-full text-left text-sm" aria-busy={isFetching}>
              <caption className="sr-only">
                Leads, page {data.page} of {totalPages}
              </caption>
              <thead className="border-b border-border text-muted-foreground">
                <tr>
                  <th scope="col" className="px-4 py-3 font-medium">
                    Name
                  </th>
                  <th scope="col" className="px-4 py-3 font-medium">
                    Company
                  </th>
                  <th scope="col" className="px-4 py-3 font-medium">
                    Status
                  </th>
                  <th scope="col" className="px-4 py-3 font-medium">
                    Territory
                  </th>
                  {isAdmin && (
                    <th scope="col" className="px-4 py-3 font-medium">
                      Assigned to
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {data.items.map((l) => (
                  <tr key={l.id} className="border-b border-border last:border-0">
                    <th scope="row" className="px-4 py-3 font-medium">
                      <Link className="text-primary underline" to={`/app/leads/${l.id}`}>
                        {l.name}
                      </Link>
                    </th>
                    <td className="px-4 py-3">{l.companyName ?? '—'}</td>
                    <td className="px-4 py-3">
                      <Badge tone={STATUS_TONE[l.status]}>{STATUS_LABEL[l.status]}</Badge>
                    </td>
                    <td className="px-4 py-3">{l.territory?.name ?? '—'}</td>
                    {isAdmin && <td className="px-4 py-3">{l.assignedTo?.name ?? 'Unassigned'}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      {data && data.total > data.pageSize && (
        <nav aria-label="Pagination" className="flex items-center justify-between text-sm">
          <span aria-live="polite">
            Page {data.page} of {totalPages} · {data.total} leads
          </span>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={data.page <= 1}
              onClick={() => setFilters((f) => ({ ...f, page: data.page - 1 }))}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={data.page >= totalPages}
              onClick={() => setFilters((f) => ({ ...f, page: data.page + 1 }))}
            >
              Next
            </Button>
          </div>
        </nav>
      )}
    </div>
  );
}

import { Download } from 'lucide-react';
import { useState } from 'react';
import { Alert } from '../components/ui/alert';
import { buttonVariants } from '../components/ui/button';
import { Card, CardContent } from '../components/ui/card';
import { Field } from '../components/ui/field';
import { SelectField } from '../components/ui/select';
import { Skeleton } from '../components/ui/skeleton';
import { cn } from '../lib/utils';
import { reportPath, useReport, type Membership, type ReportName } from '../lib/queries';

const REPORTS: { name: ReportName; label: string; ranged: boolean; adminOnly?: boolean }[] = [
  { name: 'agent-leads', label: 'Leads by agent', ranged: true },
  { name: 'territory-leads', label: 'Leads by territory', ranged: true },
  { name: 'lead-status', label: 'Leads by status', ranged: true },
  { name: 'visits', label: 'Visits by agent', ranged: true },
  { name: 'follow-ups', label: 'Open follow-ups', ranged: false },
  { name: 'sync', label: 'HubSpot sync problems', ranged: false, adminOnly: true },
];

const display = (value: string | number | boolean | null) =>
  typeof value === 'boolean' ? (value ? 'Yes' : 'No') : (value ?? '');

export function ReportsPage({ membership }: { membership: Membership }) {
  const tenantId = membership.tenant.id;
  const isAdmin = membership.role === 'COMPANY_ADMIN';
  const available = REPORTS.filter((r) => isAdmin || !r.adminOnly);
  const [name, setName] = useState<ReportName>('agent-leads');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const current = available.find((r) => r.name === name) ?? available[0]!;
  const range = current.ranged ? { ...(from && { from }), ...(to && { to }) } : {};
  const badRange = Boolean(current.ranged && from && to && from > to);
  const { data, isPending, isError, error } = useReport(tenantId, current.name, range, !badRange);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Reports</h1>
        <p className="text-sm text-muted-foreground">
          {isAdmin
            ? 'Company-wide numbers for your team.'
            : 'Numbers for the leads and visits that are yours.'}
        </p>
      </div>

      <Card>
        <CardContent className="flex flex-wrap items-end gap-4 pt-6">
          <div className="min-w-56">
            <SelectField
              label="Report"
              value={current.name}
              onChange={(e) => setName(e.target.value as ReportName)}
            >
              {available.map((r) => (
                <option key={r.name} value={r.name}>
                  {r.label}
                </option>
              ))}
            </SelectField>
          </div>
          {current.ranged && (
            <>
              <Field
                label="From"
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                max={to || undefined}
              />
              <Field
                label="To"
                type="date"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                min={from || undefined}
              />
            </>
          )}
          {!badRange && (
            <a
              className={cn(buttonVariants({ variant: 'outline' }))}
              href={`/api/v1${reportPath(tenantId, current.name, range, 'csv')}`}
              download
            >
              <Download aria-hidden className="size-4" /> Export CSV
            </a>
          )}
        </CardContent>
      </Card>

      {badRange && <Alert tone="danger">The start date must not be after the end date.</Alert>}
      {!badRange && isPending && (
        <Skeleton aria-busy="true" aria-label="Loading report" className="h-40" />
      )}
      {!badRange && isError && (
        <Alert tone="danger">
          {error instanceof Error ? error.message : 'We could not load this report.'}
        </Alert>
      )}
      {!badRange && data && (
        <Card>
          <CardContent className="overflow-x-auto pt-6">
            <h2 className="mb-3 text-lg font-medium">{data.title}</h2>
            {data.rows.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                Nothing to show for this report yet.
              </p>
            ) : (
              <table className="w-full text-left text-sm">
                <caption className="sr-only">{data.title}</caption>
                <thead className="text-muted-foreground">
                  <tr>
                    {data.columns.map((c) => (
                      <th key={c.key} scope="col" className="py-2 pr-4 font-medium">
                        {c.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((row, i) => (
                    <tr key={i} className="border-t border-border">
                      {data.columns.map((c, j) =>
                        j === 0 ? (
                          <th key={c.key} scope="row" className="py-2 pr-4 font-medium">
                            {display(row[c.key] ?? null)}
                          </th>
                        ) : (
                          <td key={c.key} className="py-2 pr-4">
                            {display(row[c.key] ?? null)}
                          </td>
                        ),
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {data.truncated && (
              <p className="mt-3 text-xs text-muted-foreground">
                Showing the first rows only. Narrow the dates to see the rest.
              </p>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

import { CalendarClock, CheckCircle2, Circle, Link2, Map, UserSearch, Users } from 'lucide-react';
import type { ReactNode } from 'react';
import type { OnboardingStep } from '@hey-agent/shared';
import { Link } from 'react-router';
import { LEAD_STATUSES } from '@hey-agent/shared';
import { STATUS_LABEL } from '../lib/lead-ui';
import { Alert } from '../components/ui/alert';
import { Badge } from '../components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';
import { Skeleton } from '../components/ui/skeleton';
import { useDashboard, useOnboarding, type DashboardData, type Membership } from '../lib/queries';

const STATUS_ORDER = LEAD_STATUSES as readonly string[];

const STEP_LABEL: Record<OnboardingStep, string> = {
  company_profile: 'Complete your company profile',
  add_agents: 'Add your field agents',
  create_territories: 'Create territories',
  connect_hubspot: 'Connect HubSpot',
  configure_properties: 'Configure contact properties',
  first_customer: 'Add your first customer',
};

function Stat({ label, value, icon }: { label: string; value: ReactNode; icon: ReactNode }) {
  return (
    <Card>
      <CardContent className="flex items-center gap-4 p-5">
        <span className="grid size-10 place-items-center rounded-md bg-accent text-accent-foreground">
          {icon}
        </span>
        <div>
          <p className="text-2xl font-semibold tabular-nums">{value}</p>
          <p className="text-sm text-muted-foreground">{label}</p>
        </div>
      </CardContent>
    </Card>
  );
}

/** Stored step state OR'd with what the data already proves (e.g. agents exist). */
function effectiveSteps(
  data: DashboardData,
  stored: { step: OnboardingStep; done: boolean }[] | undefined,
) {
  const derived: Partial<Record<OnboardingStep, boolean>> = {
    add_agents: (data.counts.agents ?? 0) > 0,
    create_territories: (data.counts.territories ?? 0) > 0,
    connect_hubspot: data.hubspot.connected,
    first_customer: data.counts.leads > 0,
  };
  return (stored ?? []).map((s) => ({ step: s.step, done: s.done || derived[s.step] === true }));
}

function Onboarding({ data, tenantId }: { data: DashboardData; tenantId: string }) {
  const { data: onboarding } = useOnboarding(tenantId, true);
  const steps = effectiveSteps(data, onboarding?.steps);
  if (steps.length === 0 || steps.every((s) => s.done)) return null;
  const done = steps.filter((s) => s.done).length;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Getting started</CardTitle>
        <CardDescription>
          {done} of {steps.length} steps complete
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="flex flex-col gap-2">
          {steps.map((s) => (
            <li key={s.step} className="flex items-center gap-2 text-sm">
              {s.done ? (
                <CheckCircle2 aria-hidden className="size-4 text-success" />
              ) : (
                <Circle aria-hidden className="size-4 text-muted-foreground" />
              )}
              <span className={s.done ? 'text-muted-foreground line-through' : ''}>
                {STEP_LABEL[s.step]}
              </span>
              <span className="sr-only">{s.done ? '(done)' : '(to do)'}</span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function DashboardSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading dashboard" className="flex flex-col gap-6">
      <Skeleton className="h-8 w-64" />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-24" />
        ))}
      </div>
      <Skeleton className="h-64" />
    </div>
  );
}

export function DashboardPage({ membership }: { membership: Membership }) {
  const tenantId = membership.tenant.id;
  const { data, isPending, isError, refetch } = useDashboard(tenantId);
  const isAdmin = membership.role === 'COMPANY_ADMIN';

  if (isPending) return <DashboardSkeleton />;
  if (isError)
    return (
      <Alert tone="danger">
        We could not load the dashboard.{' '}
        <button className="underline" onClick={() => void refetch()}>
          Try again
        </button>
      </Alert>
    );

  const statuses = STATUS_ORDER.filter((s) => (data.leadsByStatus[s] ?? 0) > 0);
  const maxCount = Math.max(1, ...statuses.map((s) => data.leadsByStatus[s] ?? 0));

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{isAdmin ? 'Company overview' : 'My work'}</h1>
        <p className="text-sm text-muted-foreground">{data.tenant.name}</p>
      </div>

      <section aria-label="Key figures" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          label={isAdmin ? 'Leads' : 'My leads'}
          value={data.counts.leads}
          icon={<UserSearch aria-hidden className="size-5" />}
        />
        <Stat
          label="Visits this week"
          value={data.counts.visitsThisWeek}
          icon={<CalendarClock aria-hidden className="size-5" />}
        />
        {isAdmin ? (
          <>
            <Stat
              label="Field agents"
              value={data.counts.agents ?? 0}
              icon={<Users aria-hidden className="size-5" />}
            />
            <Stat
              label="Territories"
              value={data.counts.territories ?? 0}
              icon={<Map aria-hidden className="size-5" />}
            />
          </>
        ) : (
          <Stat
            label="Follow-ups due"
            value={data.counts.followUpsDue}
            icon={<CalendarClock aria-hidden className="size-5" />}
          />
        )}
      </section>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Leads by status</CardTitle>
          </CardHeader>
          <CardContent>
            {statuses.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                {isAdmin
                  ? 'No leads yet. Leads your agents capture will appear here.'
                  : 'No leads are assigned to you yet.'}
              </p>
            ) : (
              <ul className="flex flex-col gap-3">
                {statuses.map((s) => {
                  const n = data.leadsByStatus[s] ?? 0;
                  return (
                    <li
                      key={s}
                      className="grid grid-cols-[6rem_1fr_2rem] items-center gap-3 text-sm"
                    >
                      <span>{STATUS_LABEL[s as keyof typeof STATUS_LABEL]}</span>
                      <span aria-hidden className="h-2 rounded-full bg-muted">
                        <span
                          className="block h-2 rounded-full bg-primary"
                          style={{ width: `${(n / maxCount) * 100}%` }}
                        />
                      </span>
                      <span className="text-right tabular-nums">{n}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>

        <div className="flex flex-col gap-6">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Link2 aria-hidden className="size-4" /> HubSpot
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-2 text-sm">
              <div>
                {data.hubspot.connected ? (
                  <Badge tone="success">Connected</Badge>
                ) : (
                  <Badge tone="warning">Not connected</Badge>
                )}
              </div>
              {isAdmin && data.hubspot.portalId && (
                <p className="text-muted-foreground">Account {data.hubspot.portalId}</p>
              )}
              {isAdmin && data.hubspot.failedSyncs > 0 && (
                <p className="text-danger">{data.hubspot.failedSyncs} leads failed to sync</p>
              )}
              {!data.hubspot.connected && isAdmin && (
                <p className="text-muted-foreground">
                  Connect HubSpot to sync leads to your CRM.{' '}
                  <Link className="underline" to="/app/hubspot">
                    Set up
                  </Link>
                </p>
              )}
            </CardContent>
          </Card>
          {isAdmin && <Onboarding data={data} tenantId={tenantId} />}
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Recent leads</CardTitle>
        </CardHeader>
        <CardContent>
          {data.recentLeads.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">Nothing to show yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <caption className="sr-only">Most recently added leads</caption>
                <thead className="text-muted-foreground">
                  <tr>
                    <th scope="col" className="py-2 pr-4 font-medium">
                      Name
                    </th>
                    <th scope="col" className="py-2 pr-4 font-medium">
                      Company
                    </th>
                    <th scope="col" className="py-2 pr-4 font-medium">
                      Status
                    </th>
                    <th scope="col" className="py-2 font-medium">
                      Added
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.recentLeads.map((l) => (
                    <tr key={l.id} className="border-t border-border">
                      <th scope="row" className="py-2 pr-4 font-medium">
                        <Link className="text-primary underline" to={`/app/leads/${l.id}`}>
                          {l.name}
                        </Link>
                      </th>
                      <td className="py-2 pr-4">{l.companyName ?? '—'}</td>
                      <td className="py-2 pr-4">
                        <Badge tone="info">
                          {STATUS_LABEL[l.status as keyof typeof STATUS_LABEL] ?? l.status}
                        </Badge>
                      </td>
                      <td className="py-2">{new Date(l.createdAt).toLocaleDateString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

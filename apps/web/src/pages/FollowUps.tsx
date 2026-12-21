import { Link } from 'react-router';
import { Alert } from '../components/ui/alert';
import { Badge } from '../components/ui/badge';
import { Card, CardContent } from '../components/ui/card';
import { Skeleton } from '../components/ui/skeleton';
import { formatDateTime } from '../lib/lead-ui';
import { useFollowUps, type Membership } from '../lib/queries';

export function FollowUpsPage({ membership }: { membership: Membership }) {
  const isAdmin = membership.role === 'COMPANY_ADMIN';
  const { data, isPending, isError, refetch } = useFollowUps(membership.tenant.id);
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Follow-ups</h1>
        <p className="text-sm text-muted-foreground">
          Leads whose latest visit has a follow-up planned, soonest first.
        </p>
      </div>
      {isPending && <Skeleton aria-busy="true" aria-label="Loading follow-ups" className="h-32" />}
      {isError && (
        <Alert tone="danger">
          We could not load follow-ups.{' '}
          <button className="underline" onClick={() => void refetch()}>
            Try again
          </button>
        </Alert>
      )}
      {data && data.followUps.length === 0 && (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            Nothing to follow up. Add a follow-up date when you log a visit.
          </CardContent>
        </Card>
      )}
      {data && data.followUps.length > 0 && (
        <Card>
          <CardContent className="p-0">
            <ul className="divide-y divide-border">
              {data.followUps.map((f) => (
                <li key={f.visitId} className="flex flex-wrap items-center gap-3 px-5 py-4 text-sm">
                  <div className="mr-auto">
                    <Link
                      className="font-medium text-primary underline"
                      to={`/app/leads/${f.leadId}`}
                    >
                      {f.leadName}
                    </Link>
                    <p className="text-xs text-muted-foreground">
                      {[f.companyName, f.lastOutcome, isAdmin ? f.assignedTo : null]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </div>
                  <span>{formatDateTime(f.dueAt)}</span>
                  {f.overdue ? <Badge tone="danger">Overdue</Badge> : <Badge>Upcoming</Badge>}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

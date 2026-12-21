import { Link, useParams } from 'react-router';
import { LeadForm } from '../components/LeadForm';
import { Alert } from '../components/ui/alert';
import { Skeleton } from '../components/ui/skeleton';
import { useLead, type Membership } from '../lib/queries';

export function LeadNewPage({ membership }: { membership: Membership }) {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link to="/app/leads" className="text-sm text-primary underline">
          All leads
        </Link>
        <h1 className="mt-2 text-2xl font-semibold">New lead</h1>
      </div>
      <LeadForm membership={membership} />
    </div>
  );
}

export function LeadEditPage({ membership }: { membership: Membership }) {
  const { id = '' } = useParams();
  const { data: lead, isPending, isError } = useLead(membership.tenant.id, id);
  if (isPending) return <Skeleton aria-busy="true" aria-label="Loading lead" className="h-64" />;
  if (isError)
    return <Alert tone="danger">This lead does not exist or you do not have access to it.</Alert>;
  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link to={`/app/leads/${lead.id}`} className="text-sm text-primary underline">
          Back to {lead.name}
        </Link>
        <h1 className="mt-2 text-2xl font-semibold">Edit lead</h1>
      </div>
      <LeadForm membership={membership} lead={lead} />
    </div>
  );
}

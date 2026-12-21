import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { VisitDialog } from '../components/VisitDialog';
import { Alert } from '../components/ui/alert';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';
import { Dialog, DialogClose, DialogContent, DialogTrigger } from '../components/ui/dialog';
import { SelectField } from '../components/ui/select';
import { Skeleton } from '../components/ui/skeleton';
import { api, ApiError } from '../lib/api';
import { formatDateTime, STATUS_LABEL, STATUS_OPTIONS, STATUS_TONE } from '../lib/lead-ui';
import { useAgents, useLead, useVisits, type Lead, type Membership } from '../lib/queries';

const messageOf = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong');

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd>{children || '—'}</dd>
    </>
  );
}

function VisitHistory({ tenantId, leadId }: { tenantId: string; leadId: string }) {
  const { data, isPending, isError } = useVisits(tenantId, leadId);
  if (isPending) return <Skeleton aria-busy="true" aria-label="Loading visits" className="h-16" />;
  if (isError) return <Alert tone="danger">We could not load visits.</Alert>;
  if (data.visits.length === 0)
    return <p className="text-sm text-muted-foreground">No visits logged yet.</p>;
  return (
    <ol className="flex flex-col gap-4">
      {data.visits.map((v) => (
        <li key={v.id} className="border-l-2 border-border pl-4 text-sm">
          <p className="font-medium">
            {v.outcome ?? 'Visit'}{' '}
            <span className="font-normal text-muted-foreground">
              · {formatDateTime(v.visitedAt)} · {v.by.name}
            </span>
          </p>
          {v.notes && <p className="mt-1 whitespace-pre-wrap">{v.notes}</p>}
          {v.nextFollowUpAt && (
            <p className="mt-1 text-muted-foreground">
              Follow-up: {formatDateTime(v.nextFollowUpAt)}
            </p>
          )}
        </li>
      ))}
    </ol>
  );
}

function Assign({ tenantId, lead }: { tenantId: string; lead: Lead }) {
  const queryClient = useQueryClient();
  const team = useAgents(tenantId, true);
  const assign = useMutation({
    mutationFn: (memberId: string | null) =>
      api.post(`/t/${tenantId}/leads/${lead.id}/assign`, { memberId }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['lead', tenantId, lead.id] });
      await queryClient.invalidateQueries({ queryKey: ['leads', tenantId] });
    },
  });
  return (
    <div className="flex flex-col gap-2">
      {assign.isError && <Alert tone="danger">{messageOf(assign.error)}</Alert>}
      <SelectField
        label="Assigned to"
        value={lead.assignedTo?.id ?? ''}
        onChange={(e) => assign.mutate(e.target.value || null)}
        disabled={assign.isPending}
      >
        <option value="">Unassigned</option>
        {team.data?.members
          .filter((m) => m.status === 'ACTIVE')
          .map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
      </SelectField>
    </div>
  );
}

export function LeadDetailPage({ membership }: { membership: Membership }) {
  const { id = '' } = useParams();
  const tenantId = membership.tenant.id;
  const isAdmin = membership.role === 'COMPANY_ADMIN';
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: lead, isPending, isError } = useLead(tenantId, id);
  const [notice, setNotice] = useState<string | null>(null);

  const setStatus = useMutation({
    mutationFn: (status: string) => api.patch(`/t/${tenantId}/leads/${id}`, { status }),
    onSuccess: async () => {
      setNotice('Status updated.');
      await queryClient.invalidateQueries({ queryKey: ['lead', tenantId, id] });
      await queryClient.invalidateQueries({ queryKey: ['leads', tenantId] });
      await queryClient.invalidateQueries({ queryKey: ['dashboard', tenantId] });
    },
  });
  const remove = useMutation({
    mutationFn: () => api.delete(`/t/${tenantId}/leads/${id}`),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['leads', tenantId] });
      await queryClient.invalidateQueries({ queryKey: ['dashboard', tenantId] });
      navigate('/app/leads');
    },
  });

  if (isPending) return <Skeleton aria-busy="true" aria-label="Loading lead" className="h-64" />;
  if (isError)
    return (
      <div className="flex flex-col gap-4">
        <Alert tone="danger">This lead does not exist or you do not have access to it.</Alert>
        <Button asChild variant="outline" className="self-start">
          <Link to="/app/leads">Back to leads</Link>
        </Button>
      </div>
    );

  const address = [lead.address, lead.city, lead.state, lead.postalCode, lead.country]
    .filter(Boolean)
    .join(', ');

  return (
    <div className="flex flex-col gap-6">
      <Link to="/app/leads" className="text-sm text-primary underline">
        All leads
      </Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{lead.name}</h1>
          <p className="mt-1 flex items-center gap-2 text-sm text-muted-foreground">
            {lead.companyName}
            <Badge tone={STATUS_TONE[lead.status]}>{STATUS_LABEL[lead.status]}</Badge>
          </p>
        </div>
        <div className="flex gap-2">
          <VisitDialog tenantId={tenantId} leadId={lead.id} />
          <Button asChild variant="outline">
            <Link to={`/app/leads/${lead.id}/edit`}>Edit</Link>
          </Button>
          {isAdmin && (
            <Dialog>
              <DialogTrigger asChild>
                <Button variant="outline">Delete</Button>
              </DialogTrigger>
              <DialogContent
                title={`Delete ${lead.name}?`}
                description="The lead is removed from lists and reports."
              >
                <div className="flex justify-end gap-2">
                  <DialogClose asChild>
                    <Button variant="outline">Cancel</Button>
                  </DialogClose>
                  <DialogClose asChild>
                    <Button onClick={() => remove.mutate()}>Delete lead</Button>
                  </DialogClose>
                </div>
              </DialogContent>
            </Dialog>
          )}
        </div>
      </div>

      <div aria-live="polite">{notice && <Alert tone="success">{notice}</Alert>}</div>
      {(remove.isError || setStatus.isError) && (
        <Alert tone="danger">{messageOf(remove.error ?? setStatus.error)}</Alert>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Details</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid grid-cols-[9rem_1fr] gap-y-2 text-sm">
              <Detail label="Email">
                {lead.email && (
                  <a className="text-primary underline" href={`mailto:${lead.email}`}>
                    {lead.email}
                  </a>
                )}
              </Detail>
              <Detail label="Phone">
                {lead.phone && (
                  <a className="text-primary underline" href={`tel:${lead.phone}`}>
                    {lead.phone}
                  </a>
                )}
              </Detail>
              <Detail label="Address">{address}</Detail>
              <Detail label="Territory">{lead.territory?.name}</Detail>
              <Detail label="Source">{lead.source}</Detail>
              <Detail label="Notes">
                {lead.notes && <span className="whitespace-pre-wrap">{lead.notes}</span>}
              </Detail>
              <Detail label="Added">{formatDateTime(lead.createdAt)}</Detail>
            </dl>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Manage</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <SelectField
              label="Status"
              value={lead.status}
              onChange={(e) => setStatus.mutate(e.target.value)}
              disabled={setStatus.isPending}
            >
              {STATUS_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </SelectField>
            {isAdmin ? (
              <Assign tenantId={tenantId} lead={lead} />
            ) : (
              <p className="text-sm text-muted-foreground">Assigned to you</p>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Visits</CardTitle>
        </CardHeader>
        <CardContent>
          <VisitHistory tenantId={tenantId} leadId={lead.id} />
        </CardContent>
      </Card>
    </div>
  );
}

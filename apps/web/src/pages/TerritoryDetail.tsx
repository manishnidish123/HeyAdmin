import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { TerritoryFormDialog } from '../components/TerritoryFormDialog';
import { Alert } from '../components/ui/alert';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';
import { Dialog, DialogClose, DialogContent, DialogTrigger } from '../components/ui/dialog';
import { SelectField } from '../components/ui/select';
import { Skeleton } from '../components/ui/skeleton';
import { api, ApiError } from '../lib/api';
import { useAgents, useTerritory, type Membership } from '../lib/queries';
import { formatArea } from './Territories';

const messageOf = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong');

export function TerritoryDetailPage({ membership }: { membership: Membership }) {
  const { id = '' } = useParams();
  const tenantId = membership.tenant.id;
  const isAdmin = membership.role === 'COMPANY_ADMIN';
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: territory, isPending, isError, error } = useTerritory(tenantId, id);
  // The team list is admin-only on the API, so only request it for admins.
  const team = useAgents(tenantId, isAdmin);
  const [pick, setPick] = useState('');

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['territory', tenantId, id] });
    await queryClient.invalidateQueries({ queryKey: ['territories', tenantId] });
  };
  const assign = useMutation({
    mutationFn: (memberId: string) =>
      api.post(`/t/${tenantId}/territories/${id}/agents`, { memberId }),
    onSuccess: async () => {
      setPick('');
      await refresh();
    },
  });
  const unassign = useMutation({
    mutationFn: (memberId: string) =>
      api.delete(`/t/${tenantId}/territories/${id}/agents/${memberId}`),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: () => api.delete(`/t/${tenantId}/territories/${id}`),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['territories', tenantId] });
      await queryClient.invalidateQueries({ queryKey: ['dashboard', tenantId] });
      navigate('/app/territories');
    },
  });

  if (isPending)
    return <Skeleton aria-busy="true" aria-label="Loading territory" className="h-40" />;
  if (isError)
    return (
      <div className="flex flex-col gap-4">
        <Alert tone="danger">
          {error instanceof ApiError && error.status === 404
            ? 'This territory does not exist or you do not have access to it.'
            : 'We could not load this territory.'}
        </Alert>
        <Button asChild variant="outline" className="self-start">
          <Link to="/app/territories">Back to territories</Link>
        </Button>
      </div>
    );

  const assignedIds = new Set(territory.agents.map((a) => a.memberId));
  const candidates = (team.data?.members ?? []).filter(
    (m) => m.status === 'ACTIVE' && !assignedIds.has(m.id),
  );
  const onAssign = (e: FormEvent) => {
    e.preventDefault();
    if (pick) assign.mutate(pick);
  };

  return (
    <div className="flex flex-col gap-6">
      <Link
        to="/app/territories"
        className="inline-flex items-center gap-1 text-sm text-primary underline"
      >
        <ArrowLeft aria-hidden className="size-4" /> All territories
      </Link>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{territory.name}</h1>
          {territory.description && (
            <p className="text-sm text-muted-foreground">{territory.description}</p>
          )}
        </div>
        {isAdmin && (
          <div className="flex gap-2">
            <TerritoryFormDialog
              tenantId={tenantId}
              territory={territory}
              trigger={<Button variant="outline">Edit</Button>}
            />
            <Dialog>
              <DialogTrigger asChild>
                <Button variant="outline">Delete</Button>
              </DialogTrigger>
              <DialogContent
                title={`Delete ${territory.name}?`}
                description="Agents are unassigned. This is refused while the territory still has active leads."
              >
                <div className="flex justify-end gap-2">
                  <DialogClose asChild>
                    <Button variant="outline">Cancel</Button>
                  </DialogClose>
                  <DialogClose asChild>
                    <Button onClick={() => remove.mutate()}>Delete territory</Button>
                  </DialogClose>
                </div>
              </DialogContent>
            </Dialog>
          </div>
        )}
      </div>

      {remove.isError && <Alert tone="danger">{messageOf(remove.error)}</Alert>}

      <Card>
        <CardHeader>
          <CardTitle>Area</CardTitle>
        </CardHeader>
        <CardContent className="text-sm">
          {territory.centerLat === null || territory.centerLng === null ? (
            <p className="text-muted-foreground">No map area set.</p>
          ) : (
            <dl className="grid grid-cols-[8rem_1fr] gap-y-1">
              <dt className="text-muted-foreground">Centre</dt>
              <dd>
                {territory.centerLat}, {territory.centerLng}
              </dd>
              <dt className="text-muted-foreground">Size</dt>
              <dd>{formatArea(territory)}</dd>
            </dl>
          )}
        </CardContent>
      </Card>

      {isAdmin && (
        <Card>
          <CardHeader>
            <CardTitle>Assigned agents</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {(assign.isError || unassign.isError) && (
              <Alert tone="danger">{messageOf(assign.error ?? unassign.error)}</Alert>
            )}
            {territory.agents.length === 0 ? (
              <p className="text-sm text-muted-foreground">No agents assigned yet.</p>
            ) : (
              <ul className="divide-y divide-border">
                {territory.agents.map((a) => (
                  <li key={a.memberId} className="flex items-center gap-3 py-2 text-sm">
                    <div className="mr-auto">
                      <p className="font-medium">{a.name}</p>
                      <p className="text-xs text-muted-foreground">{a.email}</p>
                    </div>
                    {a.status !== 'ACTIVE' && <Badge>Deactivated</Badge>}
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Remove ${a.name} from ${territory.name}`}
                      onClick={() => unassign.mutate(a.memberId)}
                    >
                      Remove
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <form onSubmit={onAssign} className="flex flex-wrap items-end gap-3">
              <SelectField
                label="Add an agent"
                value={pick}
                onChange={(e) => setPick(e.target.value)}
                disabled={candidates.length === 0}
                className="min-w-56"
              >
                <option value="">
                  {candidates.length === 0 ? 'Everyone is assigned' : 'Choose a team member'}
                </option>
                {candidates.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.email})
                  </option>
                ))}
              </SelectField>
              <Button type="submit" disabled={!pick || assign.isPending}>
                Assign
              </Button>
            </form>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

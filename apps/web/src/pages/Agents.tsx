import { inviteAgentSchema, type MemberRole } from '@hey-agent/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { MailPlus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Alert } from '../components/ui/alert';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';
import { Dialog, DialogClose, DialogContent, DialogTrigger } from '../components/ui/dialog';
import { Field } from '../components/ui/field';
import { SelectField } from '../components/ui/select';
import { Skeleton } from '../components/ui/skeleton';
import { api, ApiError } from '../lib/api';
import { validate } from '../lib/forms';
import { useAgents, type AgentMember, type Membership } from '../lib/queries';

const ROLE_LABEL: Record<MemberRole, string> = {
  COMPANY_ADMIN: 'Admin',
  FIELD_AGENT: 'Field agent',
};

const messageOf = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong');

function InviteDialog({
  tenantId,
  onInvited,
}: {
  tenantId: string;
  onInvited: (e: string) => void;
}) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [emailError, setEmailError] = useState<string>();
  const invite = useMutation({
    mutationFn: (body: { email: string; role: MemberRole }) =>
      api.post(`/t/${tenantId}/agents/invite`, body),
    onSuccess: async (_d, vars) => {
      await queryClient.invalidateQueries({ queryKey: ['agents', tenantId] });
      await queryClient.invalidateQueries({ queryKey: ['dashboard', tenantId] });
      setOpen(false);
      onInvited(vars.email);
    },
  });

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const result = validate(inviteAgentSchema, {
      email: form.get('email'),
      role: form.get('role'),
    });
    setEmailError(result.errors?.email);
    if (result.data) invite.mutate(result.data);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) {
          invite.reset();
          setEmailError(undefined);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button>
          <MailPlus aria-hidden className="size-4" /> Invite agent
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Invite a team member"
        description="They will get an email with a link that is valid for 7 days."
      >
        <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
          {invite.isError && <Alert tone="danger">{messageOf(invite.error)}</Alert>}
          <Field
            label="Email"
            name="email"
            type="email"
            autoComplete="off"
            error={emailError}
            required
          />
          <SelectField label="Role" name="role" defaultValue="FIELD_AGENT">
            <option value="FIELD_AGENT">Field agent</option>
            <option value="COMPANY_ADMIN">Admin</option>
          </SelectField>
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <Button type="submit" disabled={invite.isPending}>
              {invite.isPending ? 'Sending…' : 'Send invitation'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DeactivateDialog({ member, onConfirm }: { member: AgentMember; onConfirm: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" aria-label={`Deactivate ${member.name}`}>
          Deactivate
        </Button>
      </DialogTrigger>
      <DialogContent
        title={`Deactivate ${member.name}?`}
        description="They lose access to this workspace immediately. You can reactivate them later."
      >
        <div className="flex justify-end gap-2">
          <DialogClose asChild>
            <Button variant="outline">Cancel</Button>
          </DialogClose>
          <Button
            onClick={() => {
              setOpen(false);
              onConfirm();
            }}
          >
            Deactivate
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function AgentsPage({ membership }: { membership: Membership }) {
  const tenantId = membership.tenant.id;
  const queryClient = useQueryClient();
  const { data, isPending, isError, refetch } = useAgents(tenantId);
  const [notice, setNotice] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['agents', tenantId] });

  const action = useMutation({
    mutationFn: (req: { method: 'post' | 'delete'; path: string }) =>
      req.method === 'post' ? api.post(req.path) : api.delete(req.path),
    onSuccess: async () => {
      await refresh();
      await queryClient.invalidateQueries({ queryKey: ['dashboard', tenantId] });
    },
  });
  const base = `/t/${tenantId}/agents`;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Agents</h1>
          <p className="text-sm text-muted-foreground">
            Invite your team and manage who has access.
          </p>
        </div>
        <InviteDialog
          tenantId={tenantId}
          onInvited={(email) => setNotice(`Invitation sent to ${email}.`)}
        />
      </div>

      <div aria-live="polite">{notice && <Alert tone="success">{notice}</Alert>}</div>
      {action.isError && <Alert tone="danger">{messageOf(action.error)}</Alert>}

      {isPending && (
        <div aria-busy="true" aria-label="Loading agents" className="flex flex-col gap-3">
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      )}
      {isError && (
        <Alert tone="danger">
          We could not load your team.{' '}
          <button className="underline" onClick={() => void refetch()}>
            Try again
          </button>
        </Alert>
      )}

      {data && (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Team</CardTitle>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <caption className="sr-only">Team members</caption>
                <thead className="text-muted-foreground">
                  <tr>
                    <th scope="col" className="py-2 pr-4 font-medium">
                      Name
                    </th>
                    <th scope="col" className="py-2 pr-4 font-medium">
                      Role
                    </th>
                    <th scope="col" className="py-2 pr-4 font-medium">
                      Status
                    </th>
                    <th scope="col" className="py-2 text-right font-medium">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.members.map((m) => (
                    <tr key={m.id} className="border-t border-border">
                      <th scope="row" className="py-3 pr-4 font-medium">
                        {m.name}
                        <span className="block text-xs font-normal text-muted-foreground">
                          {m.email}
                        </span>
                      </th>
                      <td className="py-3 pr-4">{ROLE_LABEL[m.role]}</td>
                      <td className="py-3 pr-4">
                        <Badge tone={m.status === 'ACTIVE' ? 'success' : 'neutral'}>
                          {m.status === 'ACTIVE' ? 'Active' : 'Deactivated'}
                        </Badge>
                      </td>
                      <td className="py-3 text-right">
                        {m.status === 'ACTIVE' ? (
                          <DeactivateDialog
                            member={m}
                            onConfirm={() =>
                              action.mutate({ method: 'post', path: `${base}/${m.id}/deactivate` })
                            }
                          />
                        ) : (
                          <Button
                            variant="outline"
                            size="sm"
                            aria-label={`Reactivate ${m.name}`}
                            onClick={() =>
                              action.mutate({ method: 'post', path: `${base}/${m.id}/activate` })
                            }
                          >
                            Reactivate
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Pending invitations</CardTitle>
            </CardHeader>
            <CardContent>
              {data.invitations.length === 0 ? (
                <p className="py-4 text-center text-sm text-muted-foreground">
                  No pending invitations.
                </p>
              ) : (
                <ul className="divide-y divide-border">
                  {data.invitations.map((i) => (
                    <li key={i.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
                      <div className="mr-auto">
                        <p className="font-medium">{i.email}</p>
                        <p className="text-xs text-muted-foreground">
                          {ROLE_LABEL[i.role]} ·{' '}
                          {i.expired
                            ? 'Expired'
                            : `Expires ${new Date(i.expiresAt).toLocaleDateString()}`}
                        </p>
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={`Resend invitation to ${i.email}`}
                        onClick={() => {
                          action.mutate({
                            method: 'post',
                            path: `${base}/invitations/${i.id}/resend`,
                          });
                          setNotice(`Invitation re-sent to ${i.email}.`);
                        }}
                      >
                        Resend
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Revoke invitation to ${i.email}`}
                        onClick={() =>
                          action.mutate({ method: 'delete', path: `${base}/invitations/${i.id}` })
                        }
                      >
                        Revoke
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

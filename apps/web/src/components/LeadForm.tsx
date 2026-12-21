import { createLeadSchema } from '@hey-agent/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { api, ApiError } from '../lib/api';
import { validate, type FieldErrors } from '../lib/forms';
import { STATUS_OPTIONS } from '../lib/lead-ui';
import {
  useAgents,
  useTerritories,
  type DuplicateCandidate,
  type Lead,
  type Membership,
} from '../lib/queries';
import { Alert } from './ui/alert';
import { Button } from './ui/button';
import { Field } from './ui/field';
import { SelectField } from './ui/select';

const str = (f: FormData, k: string) => String(f.get(k) ?? '').trim();

function DuplicateWarning({
  candidates,
  onForce,
  busy,
}: {
  candidates: DuplicateCandidate[];
  onForce: () => void;
  busy: boolean;
}) {
  return (
    <Alert tone="danger">
      <p className="font-medium">This looks like a lead that already exists:</p>
      <ul className="mt-2 list-disc pl-5">
        {candidates.map((c, i) => (
          <li key={c.id ?? i}>
            {c.name}
            {c.companyName ? `, ${c.companyName}` : ''} (matched on {c.matchedOn.join(' and ')})
            {c.ownedByYou && c.id ? ' - assigned to you' : ''}
            {!c.ownedByYou && !c.id ? ' - handled by a colleague' : ''}
          </li>
        ))}
      </ul>
      <Button variant="outline" size="sm" className="mt-3" onClick={onForce} disabled={busy}>
        Create it anyway
      </Button>
    </Alert>
  );
}

/** Create or edit a lead. On a 409 duplicate warning the user can review and force. */
export function LeadForm({ membership, lead }: { membership: Membership; lead?: Lead }) {
  const tenantId = membership.tenant.id;
  const isAdmin = membership.role === 'COMPANY_ADMIN';
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const territories = useTerritories(tenantId);
  const team = useAgents(tenantId, isAdmin);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [pending, setPending] = useState<unknown>(null);

  const save = useMutation({
    mutationFn: ({ body, force }: { body: unknown; force: boolean }) => {
      const q = force ? '?force=true' : '';
      return lead
        ? api.patch<Lead>(`/t/${tenantId}/leads/${lead.id}${q}`, body)
        : api.post<Lead>(`/t/${tenantId}/leads${q}`, body);
    },
    onSuccess: async (saved) => {
      await queryClient.invalidateQueries({ queryKey: ['leads', tenantId] });
      await queryClient.invalidateQueries({ queryKey: ['lead', tenantId] });
      await queryClient.invalidateQueries({ queryKey: ['dashboard', tenantId] });
      navigate(`/app/leads/${saved.id}`);
    },
  });

  const duplicates =
    save.error instanceof ApiError && save.error.code === 'DUPLICATE_LEAD'
      ? ((save.error.details as unknown as { candidates: DuplicateCandidate[] } | undefined)
          ?.candidates ?? [])
      : [];

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body: Record<string, unknown> = {
      firstName: str(f, 'firstName'),
      lastName: str(f, 'lastName'),
      email: str(f, 'email'),
      phone: str(f, 'phone'),
      companyName: str(f, 'companyName'),
      address: str(f, 'address'),
      city: str(f, 'city'),
      state: str(f, 'state'),
      postalCode: str(f, 'postalCode'),
      country: str(f, 'country'),
      source: str(f, 'source'),
      notes: str(f, 'notes'),
      status: str(f, 'status') || 'NEW',
      territoryId: str(f, 'territoryId') || null,
    };
    if (isAdmin) body.assignedMemberId = str(f, 'assignedMemberId') || null;
    const result = validate(createLeadSchema, body);
    setErrors(result.errors ?? {});
    if (!result.data) return;
    setPending(body);
    save.mutate({ body, force: false });
  }

  const d = lead;
  const message =
    save.isError && duplicates.length === 0
      ? save.error instanceof ApiError
        ? save.error.message
        : 'Something went wrong'
      : null;

  return (
    <form onSubmit={onSubmit} noValidate className="flex max-w-2xl flex-col gap-4">
      {message && <Alert tone="danger">{message}</Alert>}
      {duplicates.length > 0 && (
        <DuplicateWarning
          candidates={duplicates}
          busy={save.isPending}
          onForce={() => save.mutate({ body: pending, force: true })}
        />
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="First name"
          name="firstName"
          defaultValue={d?.firstName}
          error={errors.firstName}
          required
        />
        <Field
          label="Last name"
          name="lastName"
          defaultValue={d?.lastName}
          error={errors.lastName}
          required
        />
        <Field
          label="Email"
          name="email"
          type="email"
          defaultValue={d?.email ?? ''}
          error={errors.email}
        />
        <Field
          label="Phone"
          name="phone"
          type="tel"
          defaultValue={d?.phone ?? ''}
          error={errors.phone}
        />
        <Field
          label="Company"
          name="companyName"
          defaultValue={d?.companyName ?? ''}
          error={errors.companyName}
        />
        <Field
          label="Source"
          name="source"
          defaultValue={d?.source ?? ''}
          hint="For example: walk-in, referral"
          error={errors.source}
        />
      </div>
      <Field
        label="Street address"
        name="address"
        defaultValue={d?.address ?? ''}
        error={errors.address}
      />
      <div className="grid gap-4 sm:grid-cols-4">
        <Field label="City" name="city" defaultValue={d?.city ?? ''} error={errors.city} />
        <Field
          label="State / region"
          name="state"
          defaultValue={d?.state ?? ''}
          error={errors.state}
        />
        <Field
          label="Postal code"
          name="postalCode"
          defaultValue={d?.postalCode ?? ''}
          error={errors.postalCode}
        />
        <Field
          label="Country"
          name="country"
          defaultValue={d?.country ?? ''}
          error={errors.country}
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <SelectField label="Status" name="status" defaultValue={d?.status ?? 'NEW'}>
          {STATUS_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </SelectField>
        <SelectField label="Territory" name="territoryId" defaultValue={d?.territory?.id ?? ''}>
          <option value="">No territory</option>
          {territories.data?.territories.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </SelectField>
        {isAdmin && (
          <SelectField
            label="Assigned to"
            name="assignedMemberId"
            defaultValue={d?.assignedTo?.id ?? ''}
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
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="notes" className="text-sm font-medium">
          Notes
        </label>
        <textarea
          id="notes"
          name="notes"
          rows={4}
          defaultValue={d?.notes ?? ''}
          aria-invalid={errors.notes ? true : undefined}
          className="rounded-md border border-border bg-card px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
        />
        {errors.notes && <p className="text-xs text-danger">{errors.notes}</p>}
      </div>
      <div className="flex gap-2">
        <Button type="submit" disabled={save.isPending}>
          {save.isPending ? 'Saving…' : lead ? 'Save changes' : 'Create lead'}
        </Button>
        <Button variant="outline" onClick={() => navigate(-1)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

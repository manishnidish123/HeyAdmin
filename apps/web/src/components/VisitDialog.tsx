import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';
import { localToIso, VISIT_OUTCOMES } from '../lib/lead-ui';
import { Alert } from './ui/alert';
import { Button } from './ui/button';
import { Dialog, DialogClose, DialogContent, DialogTrigger } from './ui/dialog';
import { Field } from './ui/field';
import { SelectField } from './ui/select';

export function VisitDialog({ tenantId, leadId }: { tenantId: string; leadId: string }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [followUpError, setFollowUpError] = useState<string>();

  const log = useMutation({
    mutationFn: (body: unknown) => api.post(`/t/${tenantId}/leads/${leadId}/visits`, body),
    onSuccess: async () => {
      await Promise.all(
        ['visits', 'follow-ups', 'dashboard'].map((k) =>
          queryClient.invalidateQueries({ queryKey: [k, tenantId] }),
        ),
      );
      setOpen(false);
    },
  });

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const followUp = localToIso(String(f.get('nextFollowUpAt') ?? ''));
    if (followUp && new Date(followUp).getTime() <= Date.now()) {
      setFollowUpError('Choose a follow-up time in the future');
      return;
    }
    setFollowUpError(undefined);
    log.mutate({
      outcome: String(f.get('outcome') ?? '') || null,
      notes: String(f.get('notes') ?? '').trim() || null,
      nextFollowUpAt: followUp,
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) {
          log.reset();
          setFollowUpError(undefined);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button>Log visit</Button>
      </DialogTrigger>
      <DialogContent title="Log a visit" description="Records that you visited just now.">
        <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
          {log.isError && (
            <Alert tone="danger">
              {log.error instanceof ApiError ? log.error.message : 'Something went wrong'}
            </Alert>
          )}
          <SelectField label="Outcome" name="outcome" defaultValue="">
            <option value="">Not specified</option>
            {VISIT_OUTCOMES.map((o) => (
              <option key={o}>{o}</option>
            ))}
          </SelectField>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="visit-notes" className="text-sm font-medium">
              Notes
            </label>
            <textarea
              id="visit-notes"
              name="notes"
              rows={3}
              className="rounded-md border border-border bg-card px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
            />
          </div>
          <Field
            label="Follow up on"
            name="nextFollowUpAt"
            type="datetime-local"
            error={followUpError}
            hint="Optional"
          />
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <Button type="submit" disabled={log.isPending}>
              {log.isPending ? 'Saving…' : 'Save visit'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

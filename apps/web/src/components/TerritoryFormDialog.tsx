import { createTerritorySchema } from '@hey-agent/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { api, ApiError } from '../lib/api';
import { validate, type FieldErrors } from '../lib/forms';
import type { Territory } from '../lib/queries';
import { Alert } from './ui/alert';
import { Button } from './ui/button';
import { Dialog, DialogClose, DialogContent, DialogTrigger } from './ui/dialog';
import { Field } from './ui/field';

/** Empty string -> null, otherwise a number (NaN stays NaN so validation rejects it). */
const num = (v: FormDataEntryValue | null): number | null => {
  const s = String(v ?? '').trim();
  return s === '' ? null : Number(s);
};
const text = (v: FormDataEntryValue | null): string | null => {
  const s = String(v ?? '').trim();
  return s === '' ? null : s;
};

export function TerritoryFormDialog({
  tenantId,
  territory,
  trigger,
  onSaved,
}: {
  tenantId: string;
  /** Omit to create a new territory. */
  territory?: Territory;
  trigger: ReactNode;
  onSaved?: (t: Territory) => void;
}) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});

  const save = useMutation({
    mutationFn: (body: unknown) =>
      territory
        ? api.patch<Territory>(`/t/${tenantId}/territories/${territory.id}`, body)
        : api.post<Territory>(`/t/${tenantId}/territories`, body),
    onSuccess: async (saved) => {
      await queryClient.invalidateQueries({ queryKey: ['territories', tenantId] });
      await queryClient.invalidateQueries({ queryKey: ['territory', tenantId] });
      await queryClient.invalidateQueries({ queryKey: ['dashboard', tenantId] });
      setOpen(false);
      onSaved?.(saved);
    },
  });

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const values = {
      name: f.get('name'),
      description: text(f.get('description')),
      centerLat: num(f.get('centerLat')),
      centerLng: num(f.get('centerLng')),
      radiusM: num(f.get('radiusM')),
    };
    const result = validate(createTerritorySchema, values);
    setErrors(result.errors ?? {});
    // Send every field (nulls included) so clearing a value actually clears it on edit.
    if (result.data) save.mutate(values);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) {
          save.reset();
          setErrors({});
        }
      }}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent
        title={territory ? 'Edit territory' : 'New territory'}
        description="The map area is optional. If you set one, fill in all three fields."
      >
        <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
          {save.isError && (
            <Alert tone="danger">
              {save.error instanceof ApiError ? save.error.message : 'Something went wrong'}
            </Alert>
          )}
          <Field
            label="Name"
            name="name"
            defaultValue={territory?.name}
            error={errors.name}
            required
          />
          <Field
            label="Description"
            name="description"
            defaultValue={territory?.description ?? ''}
            error={errors.description}
          />
          <div className="grid grid-cols-2 gap-3">
            <Field
              label="Latitude"
              name="centerLat"
              inputMode="decimal"
              defaultValue={territory?.centerLat ?? ''}
              error={errors.centerLat}
            />
            <Field
              label="Longitude"
              name="centerLng"
              inputMode="decimal"
              defaultValue={territory?.centerLng ?? ''}
              error={errors.centerLng}
            />
          </div>
          <Field
            label="Radius (metres)"
            name="radiusM"
            inputMode="numeric"
            defaultValue={territory?.radiusM ?? ''}
            error={errors.radiusM}
          />
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

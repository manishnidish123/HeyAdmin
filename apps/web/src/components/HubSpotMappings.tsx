import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';
import { useMappings, type MappingRow } from '../lib/queries';
import { Alert } from './ui/alert';
import { Button } from './ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { Skeleton } from './ui/skeleton';

const POLICY_LABEL = {
  IF_EMPTY: 'Only if empty in HubSpot',
  ALWAYS: 'Always overwrite',
  NEVER: 'Only when first created',
} as const;
const PROPERTY = /^[a-z][a-z0-9_]{0,99}$/;
const selectClass =
  'h-9 rounded-md border border-border bg-card px-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring';

export function HubSpotMappings({ tenantId }: { tenantId: string }) {
  const queryClient = useQueryClient();
  const { data, isPending, isError } = useMappings(tenantId, true);
  const [draft, setDraft] = useState<Record<string, Partial<MappingRow>>>({});
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (mappings: MappingRow[]) =>
      api.put(`/t/${tenantId}/hubspot/mappings`, {
        mappings: mappings.map(({ localField, hubspotProperty, overwritePolicy, enabled }) => ({
          localField,
          hubspotProperty,
          overwritePolicy,
          enabled,
        })),
      }),
    onSuccess: async () => {
      setDraft({});
      setSaved(true);
      await queryClient.invalidateQueries({ queryKey: ['hubspot-mappings', tenantId] });
    },
  });

  if (isPending) return <Skeleton aria-busy="true" className="h-40 max-w-3xl" />;
  if (isError || !data) return <Alert tone="danger">Could not load the field mapping.</Alert>;

  const rows = data.mappings.map((m) => ({ ...m, ...draft[m.localField] }));
  const set = (field: string, change: Partial<MappingRow>) => {
    setSaved(false);
    setDraft((d) => ({ ...d, [field]: { ...d[field], ...change } }));
  };

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    const bad = rows.find((r) => r.enabled && !PROPERTY.test(r.hubspotProperty));
    if (bad)
      return setProblem(
        `${bad.label}: use lower-case letters, digits and underscores, starting with a letter.`,
      );
    setProblem(null);
    save.mutate(rows);
  }

  return (
    <Card className="max-w-3xl">
      <CardHeader>
        <CardTitle>Field mapping</CardTitle>
        <CardDescription>
          Choose which HubSpot contact property each lead field is written to. Blank fields never
          erase anything in HubSpot. Changes apply to the next sync.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
          <div aria-live="polite">{saved && <Alert tone="success">Mapping saved.</Alert>}</div>
          {problem && <Alert tone="danger">{problem}</Alert>}
          {save.isError && (
            <Alert tone="danger">
              {save.error instanceof ApiError ? save.error.message : 'Could not save the mapping.'}
            </Alert>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Lead field to HubSpot property mapping</caption>
              <thead className="text-muted-foreground">
                <tr>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Hey! Agent field
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    HubSpot property
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    When the contact exists
                  </th>
                  <th scope="col" className="py-2 font-medium">
                    Send
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.localField} className="border-t border-border">
                    <th scope="row" className="py-2 pr-3 font-medium">
                      {r.label}
                    </th>
                    <td className="py-2 pr-3">
                      <input
                        aria-label={`HubSpot property for ${r.label}`}
                        className={`${selectClass} w-full min-w-40 font-mono text-xs`}
                        value={r.hubspotProperty}
                        onChange={(e) => set(r.localField, { hubspotProperty: e.target.value })}
                        spellCheck={false}
                        autoCapitalize="none"
                      />
                    </td>
                    <td className="py-2 pr-3">
                      <select
                        aria-label={`Overwrite rule for ${r.label}`}
                        className={selectClass}
                        value={r.overwritePolicy}
                        onChange={(e) =>
                          set(r.localField, {
                            overwritePolicy: e.target.value as MappingRow['overwritePolicy'],
                          })
                        }
                      >
                        {Object.entries(POLICY_LABEL).map(([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-2">
                      <input
                        type="checkbox"
                        aria-label={`Send ${r.label}`}
                        className="size-4"
                        checked={r.enabled}
                        onChange={(e) => set(r.localField, { enabled: e.target.checked })}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">
            Custom properties must already exist in HubSpot. Hey! Agent creates its own{' '}
            <code>hey_agent_*</code> properties automatically.
          </p>
          <Button
            type="submit"
            className="self-start"
            disabled={save.isPending || Object.keys(draft).length === 0}
          >
            {save.isPending ? 'Saving…' : 'Save mapping'}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

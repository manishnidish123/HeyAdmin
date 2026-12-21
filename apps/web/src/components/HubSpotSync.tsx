import { useMutation, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError } from '../lib/api';
import { useSyncOverview } from '../lib/queries';
import { Alert } from './ui/alert';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { Skeleton } from './ui/skeleton';

const STATUS_LABEL = {
  QUEUED: 'Waiting',
  RUNNING: 'Sending',
  SUCCEEDED: 'Sent',
  FAILED: 'Failed',
  CANCELLED: 'Skipped',
} as const;
const TONE = {
  QUEUED: 'warning',
  RUNNING: 'warning',
  SUCCEEDED: 'success',
  FAILED: 'danger',
  CANCELLED: 'neutral',
} as const;

const messageOf = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong');

export function HubSpotSync({ tenantId }: { tenantId: string }) {
  const queryClient = useQueryClient();
  const { data, isPending, isError } = useSyncOverview(tenantId, true);
  const [notice, setNotice] = useState<string | null>(null);
  const base = `/t/${tenantId}/hubspot/sync`;
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['hubspot-sync', tenantId] });

  const syncAll = useMutation({
    mutationFn: () => api.post<{ queued: number }>(`${base}/all`),
    onSuccess: async ({ queued }) => {
      setNotice(
        queued === 0
          ? 'Every lead is already waiting to sync.'
          : `${queued} ${queued === 1 ? 'lead' : 'leads'} queued to sync.`,
      );
      await refresh();
    },
  });
  const retry = useMutation({
    mutationFn: (jobId: string) => api.post(`${base}/jobs/${jobId}/retry`),
    onSuccess: async () => {
      setNotice('Retry queued.');
      await refresh();
    },
  });

  return (
    <Card className="max-w-3xl">
      <CardHeader>
        <CardTitle>Sync to HubSpot</CardTitle>
        <CardDescription>
          New and changed leads are sent to HubSpot as contacts automatically.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 text-sm">
        <div aria-live="polite">{notice && <Alert tone="success">{notice}</Alert>}</div>
        {(syncAll.isError || retry.isError) && (
          <Alert tone="danger">{messageOf(syncAll.error ?? retry.error)}</Alert>
        )}
        {isPending && <Skeleton aria-busy="true" className="h-16" />}
        {isError && <Alert tone="danger">Could not load sync status.</Alert>}
        {data && (
          <>
            <ul className="flex flex-wrap gap-x-6 gap-y-1" aria-label="Sync summary">
              <li>
                <strong>{data.summary.synced}</strong> synced
              </li>
              <li>
                <strong>{data.summary.pending}</strong> waiting
              </li>
              <li className={data.summary.failed > 0 ? 'text-danger' : undefined}>
                <strong>{data.summary.failed}</strong> failed
              </li>
              <li>
                <strong>{data.summary.notSynced}</strong> not yet synced
              </li>
            </ul>
            <Button
              variant="outline"
              className="self-start"
              disabled={syncAll.isPending}
              onClick={() => syncAll.mutate()}
            >
              <RefreshCw aria-hidden className="size-4" />{' '}
              {syncAll.isPending ? 'Queueing…' : 'Sync all leads'}
            </Button>

            {data.jobs.length === 0 ? (
              <p className="text-muted-foreground">No sync activity yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <caption className="sr-only">Recent sync activity</caption>
                  <thead className="text-muted-foreground">
                    <tr>
                      <th scope="col" className="py-2 pr-4 font-medium">
                        Lead
                      </th>
                      <th scope="col" className="py-2 pr-4 font-medium">
                        Status
                      </th>
                      <th scope="col" className="py-2 pr-4 font-medium">
                        Details
                      </th>
                      <th scope="col" className="py-2 text-right font-medium">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.jobs.map((j) => (
                      <tr key={j.id} className="border-t border-border align-top">
                        <th scope="row" className="py-3 pr-4 font-medium">
                          {j.lead.name}
                        </th>
                        <td className="py-3 pr-4">
                          <Badge tone={TONE[j.status]}>{STATUS_LABEL[j.status]}</Badge>
                        </td>
                        <td className="py-3 pr-4 text-muted-foreground">
                          {j.error ??
                            (j.status === 'QUEUED' && j.attempts > 0
                              ? `Retrying (attempt ${j.attempts + 1})`
                              : '')}
                        </td>
                        <td className="py-3 text-right">
                          {j.status === 'FAILED' && (
                            <Button
                              variant="outline"
                              size="sm"
                              aria-label={`Retry ${j.lead.name}`}
                              disabled={retry.isPending}
                              onClick={() => retry.mutate(j.id)}
                            >
                              Retry
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { HubSpotMappings } from '../components/HubSpotMappings';
import { HubSpotSync } from '../components/HubSpotSync';
import { Alert } from '../components/ui/alert';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';
import { Dialog, DialogClose, DialogContent, DialogTrigger } from '../components/ui/dialog';
import { Skeleton } from '../components/ui/skeleton';
import { api, ApiError } from '../lib/api';
import { useHubSpot, type Membership } from '../lib/queries';

const ERROR_MESSAGES: Record<string, string> = {
  access_denied: 'HubSpot access was not granted. Nothing was connected.',
  invalid_request: 'HubSpot sent an incomplete response. Please try connecting again.',
  session_required: 'Please sign in, then connect HubSpot again.',
  invalid_state: 'That connection attempt expired or was already used. Please start again.',
  not_admin: 'Only workspace admins can connect HubSpot.',
  exchange_failed: 'HubSpot did not accept the connection. Please try again.',
  missing_scopes:
    'Hey! Agent needs permission to read and write HubSpot contacts. Please connect again and approve all requested permissions.',
  portal_in_use: 'That HubSpot account is already connected to another Hey! Agent workspace.',
  already_connected: 'This workspace is already connected to a HubSpot account.',
};

const messageOf = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong');

/** Reads a one-time claim token from the URL fragment (never sent to a server or logged). */
function claimFromHash(hash: string): string | null {
  const token = new URLSearchParams(hash.replace(/^#/, '')).get('claim');
  return token && token.length >= 20 ? token : null;
}

export function HubSpotPage({ membership }: { membership: Membership }) {
  const tenantId = membership.tenant.id;
  const base = `/t/${tenantId}/hubspot`;
  const queryClient = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const { data, isPending, isError, refetch } = useHubSpot(tenantId);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [claimed, setClaimed] = useState(false);

  const params = new URLSearchParams(location.search);
  const status = params.get('status');
  const errorCode = params.get('error');

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['hubspot', tenantId] });

  const connect = useMutation({
    mutationFn: () => api.post<{ url: string }>(`${base}/connect`),
    onSuccess: ({ url }) => window.location.assign(url),
  });
  const disconnect = useMutation({
    mutationFn: () => api.post(`${base}/disconnect`),
    onSuccess: async () => {
      await refresh();
      await queryClient.invalidateQueries({ queryKey: ['dashboard', tenantId] });
    },
  });
  const claim = useMutation({
    mutationFn: (token: string) => api.post(`${base}/claim`, { token }),
    onSuccess: async () => {
      setClaimed(true);
      await refresh();
      await queryClient.invalidateQueries({ queryKey: ['dashboard', tenantId] });
    },
    onError: (e) => setClaimError(messageOf(e)),
  });

  // Pick up a claim token once, then scrub it from the address bar and history.
  const claimStarted = useRef(false);
  useEffect(() => {
    const token = claimFromHash(location.hash);
    if (!token || claimStarted.current) return;
    claimStarted.current = true;
    navigate({ pathname: location.pathname, search: location.search }, { replace: true });
    claim.mutate(token);
  }, [location.hash]);

  const installation = data?.installation;
  const connectedNow = data?.connected;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">HubSpot</h1>
        <p className="text-sm text-muted-foreground">
          Connect one HubSpot account to this workspace to sync leads to your CRM.
        </p>
      </div>

      {claimed && <Alert tone="success">HubSpot is now connected to this workspace.</Alert>}
      {claim.isPending && <Alert>Finishing your HubSpot installation…</Alert>}
      {claimError && <Alert tone="danger">{claimError}</Alert>}
      {!claimed && status === 'connected' && connectedNow && (
        <Alert tone="success">HubSpot is connected.</Alert>
      )}
      {status === 'pending' && !claim.isPending && !claimed && !claimError && (
        <Alert>Your HubSpot installation is ready to be linked to this workspace.</Alert>
      )}
      {errorCode && (
        <Alert tone="danger">
          {ERROR_MESSAGES[errorCode] ?? 'Could not connect HubSpot. Please try again.'}
        </Alert>
      )}
      {connect.isError && <Alert tone="danger">{messageOf(connect.error)}</Alert>}
      {disconnect.isError && <Alert tone="danger">{messageOf(disconnect.error)}</Alert>}

      {isPending && <Skeleton aria-busy="true" className="h-32 w-full max-w-xl" />}
      {isError && (
        <Alert tone="danger">
          Could not load HubSpot status.{' '}
          <button type="button" className="underline" onClick={() => void refetch()}>
            Try again
          </button>
        </Alert>
      )}

      {data && (
        <Card className="max-w-xl">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Link2 aria-hidden className="size-4" /> Connection
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4 text-sm">
            <div className="flex items-center gap-2">
              {data.connected ? (
                <Badge tone="success">Connected</Badge>
              ) : installation?.status === 'REVOKED' ? (
                <Badge tone="warning">Access revoked</Badge>
              ) : (
                <Badge tone="warning">Not connected</Badge>
              )}
              {installation && data.connected && (
                <span className="text-muted-foreground">Account {installation.portalId}</span>
              )}
            </div>

            {!data.configured && (
              <Alert>HubSpot integration is not configured on this server yet.</Alert>
            )}

            {installation?.status === 'REVOKED' && (
              <p className="text-muted-foreground">
                HubSpot access was removed. Connect again to resume syncing.
              </p>
            )}

            {data.connected ? (
              <Dialog>
                <DialogTrigger asChild>
                  <Button variant="outline" className="self-start">
                    Disconnect
                  </Button>
                </DialogTrigger>
                <DialogContent
                  title="Disconnect HubSpot?"
                  description="Leads will stop syncing and Hey! Agent will delete its stored access to your HubSpot account. Existing HubSpot contacts are not deleted."
                >
                  <div className="flex justify-end gap-2">
                    <DialogClose asChild>
                      <Button variant="outline">Cancel</Button>
                    </DialogClose>
                    <DialogClose asChild>
                      <Button onClick={() => disconnect.mutate()}>Disconnect</Button>
                    </DialogClose>
                  </div>
                </DialogContent>
              </Dialog>
            ) : (
              data.configured && (
                <Button
                  className="self-start"
                  disabled={connect.isPending}
                  onClick={() => connect.mutate()}
                >
                  {connect.isPending ? 'Redirecting…' : 'Connect HubSpot'}
                </Button>
              )
            )}
          </CardContent>
        </Card>
      )}

      {data?.connected && <HubSpotSync tenantId={tenantId} />}
      {data?.configured && <HubSpotMappings tenantId={tenantId} />}
    </div>
  );
}

import {
  Alert,
  Button,
  ErrorState,
  Flex,
  hubspot,
  Link,
  LoadingSpinner,
  Statistics,
  StatisticsItem,
  Text,
} from '@hubspot/ui-extensions';
import { PageTitle } from '@hubspot/ui-extensions/pages';
import { useEffect, useState } from 'react';
import { API_BASE } from './config.ts';

type Home =
  | {
      state: 'connected';
      companyName: string;
      counts: {
        synced: number;
        waiting: number;
        failed: number;
        notSynced: number;
      };
      manageUrl: string;
      leadsUrl: string;
    }
  | { state: 'pending'; expiresAt: string }
  | { state: 'not_connected'; signInUrl: string };

type Load =
  { kind: 'loading' } | { kind: 'ready'; home: Home } | { kind: 'error' };

export const HomePage = () => {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [claimUrl, setClaimUrl] = useState<string | null>(null);
  const [claimError, setClaimError] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const res = await hubspot.fetch(`${API_BASE}/home`, {
          method: 'GET',
          timeout: 10_000,
        });
        if (cancelled) return;
        if (!res.ok) return setLoad({ kind: 'error' });
        setLoad({ kind: 'ready', home: (await res.json()) as Home });
      } catch {
        if (!cancelled) setLoad({ kind: 'error' });
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, []);

  /** Asks for a fresh one-time link, shown as a normal link so nothing opens by surprise. */
  const getSetupLink = async () => {
    setBusy(true);
    setClaimError(false);
    try {
      const res = await hubspot.fetch(`${API_BASE}/home/claim-link`, {
        method: 'POST',
        timeout: 10_000,
      });
      if (!res.ok) return setClaimError(true);
      setClaimUrl(((await res.json()) as { url: string }).url);
    } catch {
      setClaimError(true);
    } finally {
      setBusy(false);
    }
  };

  if (load.kind === 'loading') return <LoadingSpinner label="Loading" />;
  if (load.kind === 'error')
    return (
      <>
        <PageTitle>Hey! Agent</PageTitle>
        <ErrorState title="Could not load Hey! Agent">
          <Text>
            Please refresh the page. If this keeps happening, contact your
            admin.
          </Text>
        </ErrorState>
      </>
    );

  const { home } = load;
  return (
    <>
      <PageTitle>Hey! Agent</PageTitle>
      {home.state === 'connected' && (
        <Flex direction="column" gap="md">
          <Text>
            Connected to{' '}
            <Text inline format={{ fontWeight: 'bold' }}>
              {home.companyName}
            </Text>
            . Leads captured by your field team appear here as contacts.
          </Text>
          <Statistics>
            <StatisticsItem
              label="Synced leads"
              number={String(home.counts.synced)}
            />
            <StatisticsItem
              label="Waiting to sync"
              number={String(home.counts.waiting)}
            />
            <StatisticsItem
              label="Failed"
              number={String(home.counts.failed)}
            />
          </Statistics>
          {home.counts.failed > 0 && (
            <Alert title="Some leads did not sync" variant="warning">
              Open Hey! Agent to see why and retry them.
            </Alert>
          )}
          <Flex direction="row" gap="md">
            <Link href={{ url: home.leadsUrl, external: true }}>
              Open leads in Hey! Agent
            </Link>
            <Link href={{ url: home.manageUrl, external: true }}>
              Manage connection and field mapping
            </Link>
          </Flex>
        </Flex>
      )}
      {home.state === 'pending' && (
        <Flex direction="column" gap="md">
          <Alert title="One more step" variant="info">
            Hey! Agent is installed in this HubSpot account but is not linked to
            a Hey! Agent workspace yet. A workspace admin needs to sign in and
            finish setup within 24 hours.
          </Alert>
          {claimUrl ? (
            <Link href={{ url: claimUrl, external: true }}>
              Open Hey! Agent to finish setup
            </Link>
          ) : (
            <Button onClick={getSetupLink} disabled={busy}>
              Get setup link
            </Button>
          )}
          {claimError && (
            <Alert title="Could not create a setup link" variant="danger">
              Please try again.
            </Alert>
          )}
        </Flex>
      )}
      {home.state === 'not_connected' && (
        <Flex direction="column" gap="md">
          <Text>
            This HubSpot account is not connected to a Hey! Agent workspace. A
            workspace admin can connect it from the HubSpot page in Hey! Agent.
          </Text>
          <Link href={{ url: home.signInUrl, external: true }}>
            Open Hey! Agent
          </Link>
        </Flex>
      )}
    </>
  );
};

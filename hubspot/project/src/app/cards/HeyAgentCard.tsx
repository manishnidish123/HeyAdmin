import {
  Alert,
  Divider,
  EmptyState,
  ErrorState,
  Flex,
  Heading,
  hubspot,
  Link,
  LoadingSpinner,
  StatusTag,
  Text,
} from '@hubspot/ui-extensions';
import type { CrmContext } from '@hubspot/ui-extensions';
import { useEffect, useState } from 'react';
import { API_BASE } from './config.ts';

interface CardData {
  linked: boolean;
  lead?: {
    id: string;
    name: string;
    companyName: string | null;
    status: string;
    assignedTo: string | null;
    territory: string | null;
    syncStatus: 'NOT_SYNCED' | 'PENDING' | 'SYNCED' | 'FAILED';
    lastSyncedAt: string | null;
    openUrl: string;
  };
  nextFollowUp?: { dueAt: string; overdue: boolean } | null;
  visits?: {
    id: string;
    visitedAt: string;
    outcome: string | null;
    agent: string;
  }[];
}

type State =
  | { kind: 'loading' }
  | { kind: 'ready'; data: CardData }
  | { kind: 'not_connected' }
  | { kind: 'error' };

const formatDate = (iso: string) => new Date(iso).toLocaleDateString();

const SYNC_LABEL = {
  SYNCED: 'Synced',
  PENDING: 'Waiting to sync',
  FAILED: 'Sync failed',
  NOT_SYNCED: 'Not synced',
} as const;
const SYNC_VARIANT = {
  SYNCED: 'success',
  PENDING: 'warning',
  FAILED: 'danger',
  NOT_SYNCED: 'default',
} as const;

interface CardProps {
  context: CrmContext;
}

const HeyAgentCard = ({ context }: CardProps) => {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const objectId = context.crm.objectId;

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        // HubSpot adds the portal and user to the URL and signs the request; the API only trusts those.
        const res = await hubspot.fetch(
          `${API_BASE}/card?objectId=${encodeURIComponent(String(objectId))}`,
          {
            method: 'GET',
            timeout: 10_000,
          },
        );
        if (cancelled) return;
        if (res.status === 404) return setState({ kind: 'not_connected' });
        if (!res.ok) return setState({ kind: 'error' });
        setState({ kind: 'ready', data: (await res.json()) as CardData });
      } catch {
        if (!cancelled) setState({ kind: 'error' });
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [objectId]);

  if (state.kind === 'loading')
    return <LoadingSpinner label="Loading Hey! Agent details" />;
  if (state.kind === 'not_connected')
    return (
      <EmptyState title="Hey! Agent is not connected" layout="vertical">
        <Text>
          An admin can connect this HubSpot account from the Hey! Agent app.
        </Text>
      </EmptyState>
    );
  if (state.kind === 'error')
    return (
      <ErrorState title="Could not load Hey! Agent details">
        <Text>
          Please refresh the page. If this keeps happening, contact your admin.
        </Text>
      </ErrorState>
    );

  const { lead, nextFollowUp, visits = [] } = state.data;
  if (!state.data.linked || !lead)
    return (
      <EmptyState title="Not a Hey! Agent lead" layout="vertical">
        <Text>
          This contact was not created from a lead captured in Hey! Agent.
        </Text>
      </EmptyState>
    );

  return (
    <Flex direction="column" gap="sm">
      <Flex direction="row" justify="between" align="center" gap="sm">
        <Heading>{lead.name}</Heading>
        <StatusTag variant={SYNC_VARIANT[lead.syncStatus]}>
          {SYNC_LABEL[lead.syncStatus]}
        </StatusTag>
      </Flex>
      {lead.companyName && <Text>{lead.companyName}</Text>}
      <Text>
        <Text inline format={{ fontWeight: 'bold' }}>
          Status:
        </Text>{' '}
        {lead.status}
      </Text>
      <Text>
        <Text inline format={{ fontWeight: 'bold' }}>
          Assigned agent:
        </Text>{' '}
        {lead.assignedTo ?? 'Unassigned'}
      </Text>
      <Text>
        <Text inline format={{ fontWeight: 'bold' }}>
          Territory:
        </Text>{' '}
        {lead.territory ?? 'None'}
      </Text>
      {nextFollowUp && (
        <Alert
          title={nextFollowUp.overdue ? 'Follow-up overdue' : 'Next follow-up'}
          variant={nextFollowUp.overdue ? 'danger' : 'info'}
        >
          {formatDate(nextFollowUp.dueAt)}
        </Alert>
      )}
      <Divider />
      <Heading>Recent visits</Heading>
      {visits.length === 0 ? (
        <Text variant="microcopy">No visits logged yet.</Text>
      ) : (
        visits.map((v) => (
          <Text key={v.id}>
            {formatDate(v.visitedAt)}: {v.outcome ?? 'Visit'} ({v.agent})
          </Text>
        ))
      )}
      <Divider />
      <Link href={{ url: lead.openUrl, external: true }}>
        Open in Hey! Agent
      </Link>
    </Flex>
  );
};

hubspot.extend<'crm.record.sidebar'>(({ context }) => (
  <HeyAgentCard context={context as CrmContext} />
));

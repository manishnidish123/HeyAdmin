import { withPortal, withTenant, type Database } from '@hey-agent/database';
import {
  ConnectionRevokedError,
  NotConnectedError,
  type TokenManager,
} from '@hey-agent/hubspot-client';
import type { SyncLogger } from './processor';

/**
 * The only fields we keep from a HubSpot webhook delivery. No property values and no personal
 * data: just which account, which kind of event and which contact.
 */
export interface WebhookEvent {
  eventId?: number | string | undefined;
  portalId: number;
  subscriptionType: string;
  objectId?: number | undefined;
  primaryObjectId?: number | undefined;
  mergedObjectIds?: number[] | undefined;
  occurredAt?: number | undefined;
}

export interface WebhookDeps {
  db: Database;
  logger: SyncLogger;
}

export interface WebhookResult {
  handled: number;
  ignored: number;
  unknownPortal: number;
}

const auditRow = (tenantId: string, action: string, metadata: Record<string, number | string>) => ({
  tenantId,
  actorUserId: null,
  action,
  entity: 'lead',
  entityId: null,
  ip: null,
  metadata,
});

/**
 * Applies HubSpot webhook events. Each event names a portal; the company is found from that
 * portal's ACTIVE installation (never from the payload), and everything after runs under that
 * company's row-level security, so an event can only touch the company that owns the portal.
 * Handlers are idempotent: HubSpot may deliver an event more than once.
 */
export async function processWebhookEvents(
  deps: WebhookDeps,
  events: WebhookEvent[],
): Promise<WebhookResult> {
  const result: WebhookResult = { handled: 0, ignored: 0, unknownPortal: 0 };
  for (const event of events) {
    const type = event.subscriptionType;
    if (type !== 'contact.deletion' && type !== 'contact.merge') {
      result.ignored++;
      continue;
    }
    const portalId = BigInt(event.portalId);
    const installation = await withPortal(deps.db, portalId, (tx) =>
      tx.hubSpotInstallation.findFirst({
        where: { portalId, status: 'ACTIVE' },
        select: { tenantId: true },
      }),
    );
    if (!installation) {
      result.unknownPortal++;
      continue;
    }
    const tenantId = installation.tenantId;

    if (type === 'contact.deletion' && event.objectId !== undefined) {
      const changed = await withTenant(deps.db, { tenantId }, async (tx) => {
        // The contact is gone: unlink it so the card stops claiming a match. The lead itself is
        // untouched, and its next edit creates a fresh contact.
        const { count } = await tx.lead.updateMany({
          where: { tenantId, hubspotContactId: String(event.objectId) },
          data: { hubspotContactId: null, syncStatus: 'NOT_SYNCED', lastSyncedAt: null },
        });
        if (count > 0)
          await tx.auditLog.createMany({
            data: [auditRow(tenantId, 'hubspot.contact_deleted', { leads: count })],
          });
        return count;
      });
      deps.logger.info({ tenantId, unlinked: changed }, 'processed contact.deletion');
      result.handled++;
    } else if (
      type === 'contact.merge' &&
      event.primaryObjectId !== undefined &&
      event.mergedObjectIds?.length
    ) {
      const merged = event.mergedObjectIds.map(String);
      const changed = await withTenant(deps.db, { tenantId }, async (tx) => {
        // The surviving contact now represents the merged ones: point the leads at it.
        const { count } = await tx.lead.updateMany({
          where: { tenantId, hubspotContactId: { in: merged } },
          data: { hubspotContactId: String(event.primaryObjectId) },
        });
        if (count > 0)
          await tx.auditLog.createMany({
            data: [auditRow(tenantId, 'hubspot.contact_merged', { leads: count })],
          });
        return count;
      });
      deps.logger.info({ tenantId, relinked: changed }, 'processed contact.merge');
      result.handled++;
    } else {
      result.ignored++;
    }
  }
  return result;
}

// ───────────────────────────── Installation health ─────────────────────────────

export interface ReconcileDeps {
  db: Database;
  tokens: TokenManager;
  logger: SyncLogger;
}
export interface ReconcileResult {
  checked: number;
  revoked: number;
  errors: number;
}

/**
 * HubSpot does not tell project apps when a customer uninstalls, so once a day we ask: refresh
 * each ACTIVE connection's token. A refresh token HubSpot no longer honours (uninstalled or
 * revoked) comes back `invalid_grant`; the token manager then marks the installation REVOKED and
 * deletes the credentials. We also stop the company's waiting sync jobs so nothing keeps retrying.
 */
export async function reconcileInstallations(
  deps: ReconcileDeps,
  limit = 1000,
): Promise<ReconcileResult> {
  const rows = await deps.db.$queryRaw<{ tenant_id: string }[]>`
    SELECT tenant_id FROM app_list_active_installations(${limit}::integer)`;
  const result: ReconcileResult = { checked: 0, revoked: 0, errors: 0 };

  for (const { tenant_id: tenantId } of rows) {
    result.checked++;
    try {
      await withTenant(deps.db, { tenantId }, (tx) =>
        tx.oAuthCredential.updateMany({
          where: { tenantId },
          data: { accessExpiresAt: new Date(0) }, // forces a real refresh below
        }),
      );
      await deps.tokens.getAccessToken(tenantId);
    } catch (err) {
      if (err instanceof ConnectionRevokedError || err instanceof NotConnectedError) {
        result.revoked++;
        await withTenant(deps.db, { tenantId }, async (tx) => {
          await tx.syncJob.updateMany({
            where: { tenantId, status: 'QUEUED' },
            data: { status: 'CANCELLED', lastErrorCode: 'CONNECTION_REVOKED' },
          });
          await tx.lead.updateMany({
            where: { tenantId, syncStatus: 'PENDING' },
            data: { syncStatus: 'NOT_SYNCED' },
          });
          await tx.auditLog.createMany({
            data: [
              {
                tenantId,
                action: 'hubspot.revoked',
                entity: 'hubspot_installation',
                metadata: { detectedBy: 'daily_check' },
              },
            ],
          });
        });
        deps.logger.warn({ tenantId }, 'HubSpot connection no longer valid; marked revoked');
      } else {
        // Temporary trouble (HubSpot down, network): try again at the next check.
        result.errors++;
        deps.logger.error(
          { tenantId, err: err instanceof Error ? err.message : 'unknown' },
          'installation check failed',
        );
      }
    }
  }
  return result;
}

/** Runs the check now and then on a timer (default every 6 hours). Returns a stop function. */
export function startReconciler(deps: ReconcileDeps, everyMs = 6 * 60 * 60 * 1000): () => void {
  const tick = () =>
    void reconcileInstallations(deps).catch((err) =>
      deps.logger.error(
        { err: err instanceof Error ? err.message : 'unknown' },
        'installation check crashed',
      ),
    );
  const timer = setInterval(tick, everyMs);
  tick();
  return () => clearInterval(timer);
}

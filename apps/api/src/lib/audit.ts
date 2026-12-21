import type { Database, Tx } from '@hey-agent/database';

export interface AuditEvent {
  tenantId?: string | null;
  actorUserId?: string | null;
  action: string;
  entity?: string;
  entityId?: string;
  ip?: string;
  metadata?: Record<string, string | number | boolean | null>;
}

/**
 * Appends an audit record. Uses createMany on purpose: it issues INSERT without RETURNING,
 * and tenant-less events (e.g. failed logins) would fail the SELECT policy that RETURNING needs.
 * Never put secrets or raw tokens in `metadata`.
 */
export async function audit(client: Database | Tx, event: AuditEvent): Promise<void> {
  await client.auditLog.createMany({
    data: [
      {
        tenantId: event.tenantId ?? null,
        actorUserId: event.actorUserId ?? null,
        action: event.action,
        entity: event.entity ?? null,
        entityId: event.entityId ?? null,
        ip: event.ip ?? null,
        metadata: event.metadata ?? undefined,
      },
    ],
  });
}

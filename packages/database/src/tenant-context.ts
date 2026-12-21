import type { Prisma } from './generated/client';
import type { Database } from './client';

export type Tx = Prisma.TransactionClient;

export interface TenantContext {
  /** Verified tenant (membership already checked by the caller). */
  tenantId: string;
  /** Acting user, used by policies that let a user see their own memberships. */
  userId?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuid(name: string, value: string): void {
  if (!UUID.test(value)) throw new Error(`${name} must be a UUID`);
}

/**
 * Runs `fn` inside a transaction with the tenant context set, so row-level security
 * limits every query to that tenant. `set_config(..., true)` scopes the setting to this
 * transaction only, so it cannot leak to another request on a pooled connection.
 *
 * Callers must have verified the user's membership of `tenantId` first.
 */
export async function withTenant<T>(
  db: Database,
  ctx: TenantContext,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  assertUuid('tenantId', ctx.tenantId);
  if (ctx.userId) assertUuid('userId', ctx.userId);
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${ctx.tenantId}, true), set_config('app.user_id', ${ctx.userId ?? ''}, true)`;
    return fn(tx);
  });
}

/** Runs `fn` with only the user context set (e.g. listing the user's own memberships). */
export async function withUser<T>(
  db: Database,
  userId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  assertUuid('userId', userId);
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.user_id', ${userId}, true)`;
    return fn(tx);
  });
}

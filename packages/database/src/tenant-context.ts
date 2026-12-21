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
  options?: { timeoutMs?: number },
): Promise<T> {
  assertUuid('tenantId', ctx.tenantId);
  if (ctx.userId) assertUuid('userId', ctx.userId);
  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${ctx.tenantId}, true), set_config('app.user_id', ${ctx.userId ?? ''}, true)`;
      return fn(tx);
    },
    options?.timeoutMs ? { timeout: options.timeoutMs } : undefined,
  );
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

/**
 * Runs `fn` so that exactly the invitation whose token hash is `tokenHash` (and its tenant's
 * name/status) is readable. Used by the public accept-invitation flow, before the invitee has
 * any tenant context. Writes still go through `withTenant` once the tenant is known.
 */
export async function withInvitationToken<T>(
  db: Database,
  tokenHash: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.invitation_token_hash', ${tokenHash}, true)`;
    return fn(tx);
  });
}

/**
 * Runs `fn` so that ACTIVE HubSpot installations for exactly `portalId` are readable (any
 * tenant). Used to resolve portal -> tenant when no tenant context exists yet: OAuth callbacks,
 * signed extension calls and webhooks. Everything after resolving the tenant goes through
 * `withTenant`.
 */
export async function withPortal<T>(
  db: Database,
  portalId: bigint | number,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  const id = BigInt(portalId);
  if (id <= 0n) throw new Error('portalId must be positive');
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.hubspot_portal_id', ${id.toString()}, true)`;
    return fn(tx);
  });
}

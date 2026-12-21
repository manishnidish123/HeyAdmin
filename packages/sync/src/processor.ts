import { randomInt } from 'node:crypto';
import { withTenant, type Database, type Tx } from '@hey-agent/database';
import {
  ConnectionRevokedError,
  NotConnectedError,
  type TokenManager,
} from '@hey-agent/hubspot-client';
import { ensureProperties, HubSpotRequestError, redact, type HubSpotContacts } from './hubspot-api';
import type { RateLimiter } from './limiter';
import { buildProperties, effectiveMappings, statusLabel, type LeadValues } from './mapping';
import { scheduleLeadSync } from './schedule';

export interface SyncLogger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface SyncDeps {
  db: Database;
  tokens: TokenManager;
  api: HubSpotContacts;
  limiter: RateLimiter;
  logger: SyncLogger;
  /** Attempts (counting the first) before a job is marked FAILED. */
  maxAttempts?: number;
  /** Retry delay in ms for failure number `attempt` (1-based). Overridden in tests. */
  backoffMs?: (attempt: number) => number;
  /** Portals whose Hey! Agent properties are known to exist (process-local cache). */
  readyPortals?: Set<string>;
}

export type Outcome =
  | { kind: 'done'; followUpJobId?: string }
  /** Nothing to do (already finished, lead deleted, ...). */
  | { kind: 'skipped'; reason: string }
  /** Run again after `delayMs`. */
  | { kind: 'retry'; delayMs: number }
  | { kind: 'failed'; code: string };

export const DEFAULT_MAX_ATTEMPTS = 6;

/** Exponential backoff from 15 s, capped at 30 min, with ±25% jitter so retries spread out. */
export function defaultBackoffMs(attempt: number): number {
  const base = Math.min(15_000 * 2 ** (attempt - 1), 30 * 60_000);
  return Math.round(base * (0.75 + randomInt(0, 500) / 1000));
}

const leadSelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  companyName: true,
  address: true,
  city: true,
  state: true,
  postalCode: true,
  country: true,
  source: true,
  status: true,
  hubspotContactId: true,
  updatedAt: true,
  deletedAt: true,
  assignedMember: { select: { user: { select: { name: true } } } },
  territory: { select: { name: true } },
} as const;

type LeadRow = NonNullable<Awaited<ReturnType<Tx['lead']['findFirst']>>> & {
  assignedMember: { user: { name: string } } | null;
  territory: { name: string } | null;
};

function valuesOf(lead: LeadRow): LeadValues {
  return {
    firstName: lead.firstName,
    lastName: lead.lastName,
    email: lead.email,
    phone: lead.phone,
    companyName: lead.companyName,
    address: lead.address,
    city: lead.city,
    state: lead.state,
    postalCode: lead.postalCode,
    country: lead.country,
    source: lead.source,
    status: statusLabel(lead.status),
    assignedAgent: lead.assignedMember?.user.name ?? null,
    territory: lead.territory?.name ?? null,
  };
}

/**
 * Sends one lead to the HubSpot account connected to the lead's company.
 *
 * Isolation: the portal and its credentials come from the company's own installation (looked up
 * under that company's row-level security), never from the job payload. A job can therefore only
 * ever reach the HubSpot account its own company connected.
 *
 * Safe to run more than once: the contact is upserted by the unique `hey_agent_lead_id`, and a
 * finished job is a no-op.
 */
export async function processSyncJob(
  deps: SyncDeps,
  input: { tenantId: string; jobId: string },
): Promise<Outcome> {
  const ctx = { tenantId: input.tenantId };
  const { db } = deps;
  const maxAttempts = deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const backoff = deps.backoffMs ?? defaultBackoffMs;

  const loaded = await withTenant(db, ctx, async (tx) => {
    const job = await tx.syncJob.findFirst({
      where: { tenantId: input.tenantId, id: input.jobId },
      select: { id: true, leadId: true, status: true, attempts: true },
    });
    if (!job) return null;
    if (job.status === 'SUCCEEDED' || job.status === 'FAILED' || job.status === 'CANCELLED')
      return { job, lead: null, mappings: [] };
    const lead = (await tx.lead.findFirst({
      where: { tenantId: input.tenantId, id: job.leadId },
      select: leadSelect,
    })) as LeadRow | null;
    const stored = await tx.propertyMapping.findMany({ where: { tenantId: input.tenantId } });
    return { job, lead, mappings: effectiveMappings(stored) };
  });
  if (!loaded) return { kind: 'skipped', reason: 'unknown_job' };
  const { job, lead, mappings } = loaded;
  if (job.status === 'SUCCEEDED' || job.status === 'FAILED' || job.status === 'CANCELLED')
    return { kind: 'skipped', reason: 'already_finished' };

  const finish = (
    tx: Tx,
    data: {
      status: 'SUCCEEDED' | 'FAILED' | 'QUEUED' | 'CANCELLED';
      code?: string | null;
      nextAttemptAt?: Date | null;
    },
  ) =>
    tx.syncJob.update({
      where: { id: job.id },
      data: {
        status: data.status,
        lastErrorCode: data.code ?? null,
        nextAttemptAt: data.nextAttemptAt ?? null,
      },
    });

  if (!lead || lead.deletedAt) {
    await withTenant(db, ctx, (tx) => finish(tx, { status: 'CANCELLED', code: 'LEAD_DELETED' }));
    return { kind: 'skipped', reason: 'lead_deleted' };
  }

  const started = Date.now();
  let httpStatus: number | null = null;
  let correlationId: string | null = null;

  /** Permanent failure: no retry, lead marked FAILED, error logged. */
  const fail = async (code: string, message: string): Promise<Outcome> => {
    await withTenant(db, ctx, async (tx) => {
      await finish(tx, { status: 'FAILED', code });
      await tx.syncJob.update({ where: { id: job.id }, data: { attempts: job.attempts + 1 } });
      await tx.syncLog.create({
        data: {
          tenantId: input.tenantId,
          syncJobId: job.id,
          httpStatus,
          correlationId,
          error: redact(`${code}: ${message}`),
          durationMs: Date.now() - started,
        },
      });
      await tx.lead.updateMany({
        where: { id: lead.id, tenantId: input.tenantId },
        data: { syncStatus: 'FAILED' },
      });
    });
    return { kind: 'failed', code };
  };

  /** Transient failure: back to QUEUED with a delay, or FAILED once attempts run out. */
  const retryLater = async (
    code: string,
    message: string,
    delayMs: number,
    countAttempt: boolean,
  ) => {
    const attempts = job.attempts + (countAttempt ? 1 : 0);
    if (countAttempt && attempts >= maxAttempts)
      return fail(code, `${message} (gave up after ${attempts} attempts)`);
    await withTenant(db, ctx, async (tx) => {
      await tx.syncJob.update({
        where: { id: job.id },
        data: {
          status: 'QUEUED',
          attempts: attempts,
          lastErrorCode: code,
          nextAttemptAt: new Date(Date.now() + delayMs),
        },
      });
      await tx.syncLog.create({
        data: {
          tenantId: input.tenantId,
          syncJobId: job.id,
          httpStatus,
          correlationId,
          error: redact(`${code}: ${message}`),
          durationMs: Date.now() - started,
        },
      });
    });
    return { kind: 'retry', delayMs } as const;
  };

  try {
    // 1. A fresh token for THIS company's installation.
    let session: { accessToken: string; portalId: bigint };
    try {
      session = await deps.tokens.getAccessToken(input.tenantId);
    } catch (err) {
      if (err instanceof NotConnectedError)
        return await fail('NOT_CONNECTED', 'HubSpot is not connected');
      if (err instanceof ConnectionRevokedError)
        return await fail('CONNECTION_REVOKED', 'HubSpot access was revoked; reconnect to resume');
      return await retryLater(
        'TOKEN_REFRESH',
        'Could not refresh the HubSpot token',
        backoff(job.attempts + 1),
        true,
      );
    }

    // 2. Respect HubSpot's per-account rate limit (waiting does not use up an attempt).
    const wait = await deps.limiter.acquire(session.portalId, 3);
    if (wait > 0)
      return await retryLater('RATE_LIMITED', 'Waiting for the HubSpot rate limit', wait, false);

    const run = async (token: string) => {
      const portalKey = session.portalId.toString();
      if (!deps.readyPortals?.has(portalKey)) {
        await ensureProperties(deps.api, token);
        deps.readyPortals?.add(portalKey);
      }
      const values = valuesOf(lead);
      let contactId = lead.hubspotContactId;

      if (contactId) {
        const first = buildProperties(values, mappings, { create: false });
        let existing: Record<string, string | null | undefined> | undefined;
        if (first.needsExisting.length > 0) {
          try {
            existing = await deps.api.get(token, contactId, first.needsExisting);
          } catch (err) {
            if (err instanceof HubSpotRequestError && err.status === 404)
              contactId = null; // deleted in HubSpot
            else throw err;
          }
        }
        if (contactId) {
          const { properties } = buildProperties(values, mappings, { create: false, existing });
          if (Object.keys(properties).length > 0) {
            try {
              await deps.api.update(token, contactId, properties);
            } catch (err) {
              if (err instanceof HubSpotRequestError && err.status === 404) contactId = null;
              else throw err;
            }
          }
        }
      }
      if (!contactId) {
        const { properties } = buildProperties(values, mappings, { create: true });
        contactId = await deps.api.upsert(token, lead.id, properties);
      }
      return contactId;
    };

    let contactId: string;
    try {
      try {
        contactId = await run(session.accessToken);
      } catch (err) {
        if (!(err instanceof HubSpotRequestError) || err.kind !== 'auth') throw err;
        // The token was rejected early (rotated or revoked elsewhere): refresh once and retry.
        await withTenant(db, ctx, (tx) =>
          tx.oAuthCredential.updateMany({
            where: { tenantId: input.tenantId },
            data: { accessExpiresAt: new Date(0) },
          }),
        );
        const again = await deps.tokens.getAccessToken(input.tenantId);
        contactId = await run(again.accessToken);
      }
    } catch (err) {
      if (err instanceof ConnectionRevokedError)
        return await fail('CONNECTION_REVOKED', 'HubSpot access was revoked; reconnect to resume');
      if (err instanceof NotConnectedError)
        return await fail('NOT_CONNECTED', 'HubSpot is not connected');
      if (!(err instanceof HubSpotRequestError)) throw err;
      httpStatus = err.status || null;
      correlationId = err.correlationId ?? null;
      switch (err.kind) {
        case 'rate_limited':
          return await retryLater('RATE_LIMITED', err.message, err.retryAfterMs ?? 10_000, false);
        case 'retryable':
        case 'auth':
          return await retryLater(err.code, err.message, backoff(job.attempts + 1), true);
        default:
          return await fail(
            err.status === 403
              ? 'MISSING_SCOPE'
              : err.status === 409
                ? 'CONTACT_CONFLICT'
                : err.code,
            err.message,
          );
      }
    }

    // 3. Record success. If the lead changed while we were sending, it needs another pass.
    const newer = await withTenant(db, ctx, async (tx) => {
      const fresh = await tx.lead.findFirst({
        where: { id: lead.id, tenantId: input.tenantId },
        select: { updatedAt: true, deletedAt: true },
      });
      await finish(tx, { status: 'SUCCEEDED' });
      await tx.syncJob.update({ where: { id: job.id }, data: { attempts: job.attempts + 1 } });
      await tx.syncLog.create({
        data: {
          tenantId: input.tenantId,
          syncJobId: job.id,
          httpStatus: 200,
          durationMs: Date.now() - started,
        },
      });
      const changed =
        !!fresh && !fresh.deletedAt && fresh.updatedAt.getTime() !== lead.updatedAt.getTime();
      await tx.lead.updateMany({
        where: { id: lead.id, tenantId: input.tenantId },
        data: {
          hubspotContactId: contactId,
          lastSyncedAt: new Date(),
          syncStatus: changed ? 'PENDING' : 'SYNCED',
        },
      });
      return changed ? await scheduleLeadSync(tx, input.tenantId, lead.id) : null;
    });
    return newer ? { kind: 'done', followUpJobId: newer } : { kind: 'done' };
  } catch (err) {
    // Unexpected bug or database error: let the caller (BullMQ) retry; nothing was marked.
    deps.logger.error(
      { jobId: input.jobId, err: err instanceof Error ? err.message : 'unknown' },
      'sync job crashed',
    );
    throw err;
  }
}

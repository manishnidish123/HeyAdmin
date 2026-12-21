import { createHash } from 'node:crypto';
import { DelayedError, Queue, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Database } from '@hey-agent/database';
import { processSyncJob, type SyncDeps, type SyncLogger } from './processor';
import { processWebhookEvents, type WebhookDeps, type WebhookEvent } from './webhooks';

export const QUEUE_NAME = 'hubspot-sync';

export interface SyncJobData {
  tenantId: string;
  /** SyncJob row ID; also used as the BullMQ job ID so enqueueing twice is harmless. */
  jobId: string;
}

/** What the API needs from the queue. Tests substitute an in-memory version. */
export interface SyncQueue {
  enqueue(data: SyncJobData): Promise<void>;
  close(): Promise<void>;
}

const jobOptions = {
  // Business retries (HubSpot errors, rate limits) are tracked in the database and re-delayed by
  // the processor. These attempts only cover infrastructure crashes (database down, bug).
  attempts: 5,
  backoff: { type: 'exponential', delay: 5_000 },
  // The database is the record of what happened; keeping finished jobs would make a later
  // re-enqueue of the same ID silently do nothing.
  removeOnComplete: true,
  removeOnFail: true,
} as const;

export function createBullQueue(connection: Redis, queueName = QUEUE_NAME): SyncQueue {
  const queue = new Queue<SyncJobData>(queueName, { connection });
  return {
    async enqueue(data) {
      await queue.add('sync-lead', data, { ...jobOptions, jobId: data.jobId });
    },
    close: () => queue.close(),
  };
}

export function createSyncWorker(
  connection: Redis,
  deps: SyncDeps,
  queue: SyncQueue,
  options: { concurrency?: number; queueName?: string } = {},
): Worker<SyncJobData> {
  const worker = new Worker<SyncJobData>(
    options.queueName ?? QUEUE_NAME,
    async (job: Job<SyncJobData>, token?: string) => {
      const outcome = await processSyncJob(deps, job.data);
      if (outcome.kind === 'retry') {
        // Park the job until the retry time; this is not a failure and uses no BullMQ attempt.
        await job.moveToDelayed(Date.now() + outcome.delayMs, token);
        throw new DelayedError();
      }
      if (outcome.kind === 'done' && outcome.followUpJobId)
        await queue.enqueue({ tenantId: job.data.tenantId, jobId: outcome.followUpJobId });
      return outcome.kind;
    },
    { connection, concurrency: options.concurrency ?? 5 },
  );
  worker.on('failed', (job, err) =>
    deps.logger.error({ jobId: job?.data.jobId, err: err.message }, 'sync job failed unexpectedly'),
  );
  return worker;
}

/** Finds jobs saved as QUEUED that nothing is working on (API crashed before enqueueing, Redis was down). */
export async function listStaleJobs(
  db: Database,
  olderThanSeconds = 120,
  limit = 200,
): Promise<SyncJobData[]> {
  const rows = await db.$queryRaw<{ tenant_id: string; job_id: string }[]>`
    SELECT tenant_id, job_id FROM app_list_stale_sync_jobs(${olderThanSeconds}::integer, ${limit}::integer)`;
  return rows.map((r) => ({ tenantId: r.tenant_id, jobId: r.job_id }));
}

/** Periodically re-enqueues stale jobs. Enqueueing an ID that is already queued is a no-op. */
export function startSweeper(
  db: Database,
  queue: SyncQueue,
  logger: SyncLogger,
  everyMs = 60_000,
): () => void {
  const tick = async () => {
    try {
      const stale = await listStaleJobs(db);
      for (const data of stale) await queue.enqueue(data);
      if (stale.length > 0) logger.info({ count: stale.length }, 're-enqueued stale sync jobs');
    } catch (err) {
      logger.error({ err: err instanceof Error ? err.message : 'unknown' }, 'sync sweep failed');
    }
  };
  const timer = setInterval(() => void tick(), everyMs);
  void tick();
  return () => clearInterval(timer);
}

// ───────────────────────────── Webhooks ─────────────────────────────

export const WEBHOOK_QUEUE_NAME = 'hubspot-webhooks';

/** What the webhook endpoint needs from the queue. Tests substitute an in-memory version. */
export interface WebhookQueue {
  enqueue(events: WebhookEvent[]): Promise<void>;
  close(): Promise<void>;
}

export function createBullWebhookQueue(
  connection: Redis,
  queueName = WEBHOOK_QUEUE_NAME,
): WebhookQueue {
  const queue = new Queue<{ events: WebhookEvent[] }>(queueName, { connection });
  return {
    async enqueue(events) {
      // HubSpot re-delivers a batch with the same event IDs when it retries: same job ID.
      const ids = events.map((e) => e.eventId).filter((id) => id !== undefined);
      const jobId =
        ids.length === events.length
          ? createHash('sha256').update(ids.map(String).sort().join(',')).digest('hex')
          : undefined;
      await queue.add(
        'webhook-batch',
        { events },
        {
          attempts: 5,
          backoff: { type: 'exponential', delay: 5_000 },
          removeOnComplete: true,
          removeOnFail: { age: 7 * 24 * 3600 },
          ...(jobId ? { jobId } : {}),
        },
      );
    },
    close: () => queue.close(),
  };
}

export function createWebhookWorker(
  connection: Redis,
  deps: WebhookDeps,
  options: { concurrency?: number; queueName?: string } = {},
): Worker<{ events: WebhookEvent[] }> {
  const worker = new Worker<{ events: WebhookEvent[] }>(
    options.queueName ?? WEBHOOK_QUEUE_NAME,
    async (job) => processWebhookEvents(deps, job.data.events),
    { connection, concurrency: options.concurrency ?? 5 },
  );
  worker.on('failed', (job, err) =>
    deps.logger.error({ jobId: job?.id, err: err.message }, 'webhook batch failed'),
  );
  return worker;
}

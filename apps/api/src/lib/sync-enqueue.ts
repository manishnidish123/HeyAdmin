import type { AppDeps } from '../deps';

/**
 * Hands a saved sync job to the queue. Called after the database commit; a failure is only
 * logged because the job is safely stored as QUEUED and the worker's sweeper will pick it up.
 */
export async function enqueueSync(
  deps: AppDeps,
  tenantId: string,
  jobId: string | null,
): Promise<void> {
  if (!jobId || !deps.syncQueue) return;
  try {
    await deps.syncQueue.enqueue({ tenantId, jobId });
  } catch (err) {
    deps.logger.warn(
      { err: err instanceof Error ? err.message : 'unknown', jobId },
      'could not enqueue sync job; the sweeper will retry',
    );
  }
}

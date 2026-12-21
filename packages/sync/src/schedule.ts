import { randomUUID } from 'node:crypto';
import type { Tx } from '@hey-agent/database';

/**
 * Records that a lead needs syncing, inside the caller's transaction, so a lead change and its
 * sync job commit together. Returns the job to enqueue (after commit), or null when the company
 * has no active HubSpot connection. If a job is already waiting for this lead it is reused: the
 * worker reads the lead when it runs, so one waiting job always carries the latest data.
 */
export async function scheduleLeadSync(
  tx: Tx,
  tenantId: string,
  leadId: string,
): Promise<string | null> {
  const active = await tx.hubSpotInstallation.findFirst({
    where: { tenantId, status: 'ACTIVE' },
    select: { id: true },
  });
  if (!active) return null;

  await tx.lead.updateMany({
    where: { id: leadId, tenantId, deletedAt: null },
    data: { syncStatus: 'PENDING' },
  });
  const waiting = await tx.syncJob.findFirst({
    where: { tenantId, leadId, status: 'QUEUED' },
    select: { id: true },
  });
  if (waiting) return waiting.id;
  const job = await tx.syncJob.create({
    data: { tenantId, leadId, idempotencyKey: `lead:${leadId}:${randomUUID()}` },
    select: { id: true },
  });
  return job.id;
}

/** Queues a sync for every live lead that is not already waiting. Returns the new job IDs. */
export async function scheduleAllLeads(tx: Tx, tenantId: string): Promise<string[]> {
  const active = await tx.hubSpotInstallation.findFirst({
    where: { tenantId, status: 'ACTIVE' },
    select: { id: true },
  });
  if (!active) return [];
  const leads = await tx.lead.findMany({
    where: { tenantId, deletedAt: null, syncJobs: { none: { status: 'QUEUED' } } },
    select: { id: true },
  });
  const ids: string[] = [];
  for (const l of leads) {
    const job = await tx.syncJob.create({
      data: { tenantId, leadId: l.id, idempotencyKey: `lead:${l.id}:${randomUUID()}` },
      select: { id: true },
    });
    ids.push(job.id);
  }
  await tx.lead.updateMany({
    where: { tenantId, id: { in: leads.map((l) => l.id) } },
    data: { syncStatus: 'PENDING' },
  });
  return ids;
}

/** Puts a FAILED job's lead back in the queue (manual retry). Null if there is nothing to retry. */
export async function retryFailedJob(
  tx: Tx,
  tenantId: string,
  jobId: string,
): Promise<string | null> {
  const failed = await tx.syncJob.findFirst({
    where: { tenantId, id: jobId, status: 'FAILED' },
    select: { leadId: true },
  });
  if (!failed) return null;
  return scheduleLeadSync(tx, tenantId, failed.leadId);
}

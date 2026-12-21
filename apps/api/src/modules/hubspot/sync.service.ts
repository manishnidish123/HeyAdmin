import { withTenant } from '@hey-agent/database';
import {
  DEFAULT_MAPPINGS,
  effectiveMappings,
  LEAD_ID_PROPERTY,
  LOCAL_FIELD_LABEL,
  retryFailedJob,
  scheduleAllLeads,
  scheduleLeadSync,
  type LocalField,
} from '@hey-agent/sync';
import type { AppDeps } from '../../deps';
import { AppError, notFound } from '../../errors';
import { audit } from '../../lib/audit';
import { enqueueSync } from '../../lib/sync-enqueue';

interface Ctx {
  tenantId: string;
  userId: string;
}
interface Info {
  ip?: string | undefined;
}

export interface MappingInput {
  localField: LocalField;
  hubspotProperty: string;
  overwritePolicy: 'NEVER' | 'IF_EMPTY' | 'ALWAYS';
  enabled: boolean;
}

export async function getMappings(deps: AppDeps, ctx: Ctx) {
  const stored = await withTenant(deps.db, ctx, (tx) =>
    tx.propertyMapping.findMany({ where: { tenantId: ctx.tenantId } }),
  );
  return {
    leadIdProperty: LEAD_ID_PROPERTY,
    mappings: effectiveMappings(stored).map((m) => ({
      ...m,
      label: LOCAL_FIELD_LABEL[m.localField],
      isDefault: DEFAULT_MAPPINGS.some(
        (d) =>
          d.localField === m.localField &&
          d.hubspotProperty === m.hubspotProperty &&
          d.overwritePolicy === m.overwritePolicy &&
          d.enabled === m.enabled,
      ),
    })),
  };
}

export async function saveMappings(deps: AppDeps, ctx: Ctx, input: MappingInput[], info: Info) {
  const targets = input.filter((m) => m.enabled).map((m) => m.hubspotProperty);
  if (targets.includes(LEAD_ID_PROPERTY))
    throw new AppError(400, 'RESERVED_PROPERTY', `${LEAD_ID_PROPERTY} is managed by Hey! Agent`);
  if (new Set(targets).size !== targets.length)
    throw new AppError(
      400,
      'DUPLICATE_PROPERTY',
      'Two fields cannot write to the same HubSpot property',
    );

  await withTenant(deps.db, ctx, async (tx) => {
    for (const m of input)
      await tx.propertyMapping.upsert({
        where: { tenantId_localField: { tenantId: ctx.tenantId, localField: m.localField } },
        create: { tenantId: ctx.tenantId, ...m },
        update: {
          hubspotProperty: m.hubspotProperty,
          overwritePolicy: m.overwritePolicy,
          enabled: m.enabled,
        },
      });
    await audit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'hubspot.mappings_updated',
      entity: 'property_mapping',
      ip: info.ip,
      metadata: { fields: input.map((m) => m.localField).join(',') },
    });
  });
  return getMappings(deps, ctx);
}

export async function getSyncOverview(deps: AppDeps, ctx: Ctx) {
  return withTenant(deps.db, ctx, async (tx) => {
    const counts = await tx.lead.groupBy({
      by: ['syncStatus'],
      where: { tenantId: ctx.tenantId, deletedAt: null },
      _count: { _all: true },
    });
    const jobs = await tx.syncJob.findMany({
      where: { tenantId: ctx.tenantId },
      orderBy: { createdAt: 'desc' },
      take: 25,
      select: {
        id: true,
        status: true,
        attempts: true,
        nextAttemptAt: true,
        lastErrorCode: true,
        createdAt: true,
        updatedAt: true,
        lead: { select: { id: true, firstName: true, lastName: true, deletedAt: true } },
        logs: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { error: true, httpStatus: true },
        },
      },
    });
    const by = Object.fromEntries(counts.map((c) => [c.syncStatus, c._count._all]));
    return {
      summary: {
        synced: by.SYNCED ?? 0,
        pending: by.PENDING ?? 0,
        failed: by.FAILED ?? 0,
        notSynced: by.NOT_SYNCED ?? 0,
      },
      jobs: jobs.map((j) => ({
        id: j.id,
        status: j.status,
        attempts: j.attempts,
        nextAttemptAt: j.nextAttemptAt?.toISOString() ?? null,
        errorCode: j.lastErrorCode,
        error: j.logs[0]?.error ?? null,
        createdAt: j.createdAt.toISOString(),
        updatedAt: j.updatedAt.toISOString(),
        lead: { id: j.lead.id, name: `${j.lead.firstName} ${j.lead.lastName}`.trim() },
      })),
    };
  });
}

async function requireActive(deps: AppDeps, ctx: Ctx) {
  const active = await withTenant(deps.db, ctx, (tx) =>
    tx.hubSpotInstallation.findFirst({
      where: { tenantId: ctx.tenantId, status: 'ACTIVE' },
      select: { id: true },
    }),
  );
  if (!active) throw new AppError(409, 'NOT_CONNECTED', 'Connect HubSpot first');
}

/** Queues every lead (used after connecting, or after changing the field mapping). */
export async function syncAllLeads(deps: AppDeps, ctx: Ctx, info: Info) {
  await requireActive(deps, ctx);
  const ids = await withTenant(deps.db, ctx, async (tx) => {
    const created = await scheduleAllLeads(tx, ctx.tenantId);
    await audit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'hubspot.sync_all',
      entity: 'sync_job',
      ip: info.ip,
      metadata: { queued: created.length },
    });
    return created;
  });
  for (const id of ids) await enqueueSync(deps, ctx.tenantId, id);
  return { queued: ids.length };
}

export async function retryJob(deps: AppDeps, ctx: Ctx, jobId: string) {
  await requireActive(deps, ctx);
  const id = await withTenant(deps.db, ctx, (tx) => retryFailedJob(tx, ctx.tenantId, jobId));
  if (!id) throw notFound();
  await enqueueSync(deps, ctx.tenantId, id);
  return { jobId: id };
}

export async function syncLead(deps: AppDeps, ctx: Ctx, leadId: string) {
  await requireActive(deps, ctx);
  const id = await withTenant(deps.db, ctx, async (tx) => {
    const lead = await tx.lead.findFirst({
      where: { id: leadId, tenantId: ctx.tenantId, deletedAt: null },
      select: { id: true },
    });
    if (!lead) throw notFound();
    return scheduleLeadSync(tx, ctx.tenantId, leadId);
  });
  await enqueueSync(deps, ctx.tenantId, id);
  return { jobId: id };
}

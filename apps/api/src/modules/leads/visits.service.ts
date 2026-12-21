import { withTenant, type Prisma, type Tx } from '@hey-agent/database';
import type { AppDeps } from '../../deps';
import { AppError, notFound } from '../../errors';
import { audit } from '../../lib/audit';
import { leadScope, requireLeadAccess, type Ctx } from './leads.service';

interface Info {
  ip?: string | undefined;
}

const MAX_FUTURE_VISIT_MS = 5 * 60 * 1000; // clock skew allowance
const isAdmin = (ctx: Ctx) => ctx.role === 'COMPANY_ADMIN';

const visitSelect = {
  id: true,
  leadId: true,
  visitedAt: true,
  outcome: true,
  notes: true,
  nextFollowUpAt: true,
  createdAt: true,
  member: { select: { id: true, user: { select: { name: true } } } },
} satisfies Prisma.VisitSelect;

type VisitRow = Prisma.VisitGetPayload<{ select: typeof visitSelect }>;

const toVisitDto = (v: VisitRow) => ({
  id: v.id,
  leadId: v.leadId,
  visitedAt: v.visitedAt.toISOString(),
  outcome: v.outcome,
  notes: v.notes,
  nextFollowUpAt: v.nextFollowUpAt?.toISOString() ?? null,
  by: { id: v.member.id, name: v.member.user.name },
  createdAt: v.createdAt.toISOString(),
});

export async function listVisits(deps: AppDeps, ctx: Ctx, leadId: string) {
  return withTenant(deps.db, ctx, async (tx) => {
    await requireLeadAccess(tx, ctx, leadId);
    const rows = await tx.visit.findMany({
      where: { tenantId: ctx.tenantId, leadId },
      orderBy: { visitedAt: 'desc' },
      select: visitSelect,
    });
    return { visits: rows.map(toVisitDto) };
  });
}

export async function createVisit(
  deps: AppDeps,
  ctx: Ctx,
  leadId: string,
  input: {
    visitedAt?: string | undefined;
    outcome?: string | null | undefined;
    notes?: string | null | undefined;
    nextFollowUpAt?: string | null | undefined;
  },
  info: Info,
) {
  const visitedAt = input.visitedAt ? new Date(input.visitedAt) : new Date();
  if (visitedAt.getTime() > Date.now() + MAX_FUTURE_VISIT_MS)
    throw new AppError(400, 'VISIT_IN_FUTURE', 'A visit cannot be logged in the future');
  return withTenant(deps.db, ctx, async (tx) => {
    await requireLeadAccess(tx, ctx, leadId);
    const created = await tx.visit.create({
      data: {
        tenantId: ctx.tenantId,
        leadId,
        memberId: ctx.memberId,
        visitedAt,
        outcome: input.outcome ?? null,
        notes: input.notes ?? null,
        nextFollowUpAt: input.nextFollowUpAt ? new Date(input.nextFollowUpAt) : null,
      },
      select: visitSelect,
    });
    await audit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'visit.created',
      entity: 'visit',
      entityId: created.id,
      ip: info.ip,
      metadata: { leadId },
    });
    return toVisitDto(created);
  });
}

/** Admins may edit any visit; an agent only their own, and only while the lead is still theirs. */
export async function updateVisit(
  deps: AppDeps,
  ctx: Ctx,
  visitId: string,
  patch: {
    outcome?: string | null | undefined;
    notes?: string | null | undefined;
    nextFollowUpAt?: string | null | undefined;
  },
  info: Info,
) {
  return withTenant(deps.db, ctx, async (tx) => {
    const visit = await tx.visit.findFirst({
      where: {
        id: visitId,
        tenantId: ctx.tenantId,
        lead: leadScope(ctx),
        ...(isAdmin(ctx) ? {} : { memberId: ctx.memberId }),
      },
      select: { id: true, visitedAt: true },
    });
    if (!visit) throw notFound();
    if (patch.nextFollowUpAt && new Date(patch.nextFollowUpAt) <= visit.visitedAt)
      throw new AppError(400, 'VALIDATION_ERROR', 'Follow-up must be after the visit');

    const data: Prisma.VisitUpdateInput = {};
    if (patch.outcome !== undefined) data.outcome = patch.outcome;
    if (patch.notes !== undefined) data.notes = patch.notes;
    if (patch.nextFollowUpAt !== undefined)
      data.nextFollowUpAt = patch.nextFollowUpAt ? new Date(patch.nextFollowUpAt) : null;
    const updated = await tx.visit.update({ where: { id: visitId }, data, select: visitSelect });
    await audit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'visit.updated',
      entity: 'visit',
      entityId: visitId,
      ip: info.ip,
    });
    return toVisitDto(updated);
  });
}

// ───────────────────────────── Follow-ups ─────────────────────────────

/**
 * A follow-up is pending while it is on the lead's LATEST visit: logging a newer visit
 * (with or without a new follow-up) supersedes it. Scoped like leads: agents see their own.
 */
export async function pendingFollowUps(tx: Tx, ctx: Ctx, mineOnly: boolean) {
  const latest = await tx.visit.findMany({
    where: {
      tenantId: ctx.tenantId,
      lead: {
        ...leadScope(ctx),
        ...(mineOnly && isAdmin(ctx) ? { assignedMemberId: ctx.memberId } : {}),
      },
    },
    orderBy: [{ leadId: 'asc' }, { visitedAt: 'desc' }],
    distinct: ['leadId'],
    select: {
      id: true,
      leadId: true,
      nextFollowUpAt: true,
      outcome: true,
      lead: {
        select: {
          firstName: true,
          lastName: true,
          companyName: true,
          assignedMember: { select: { user: { select: { name: true } } } },
        },
      },
    },
  });
  return latest
    .filter((v): v is typeof v & { nextFollowUpAt: Date } => v.nextFollowUpAt !== null)
    .sort((a, b) => a.nextFollowUpAt.getTime() - b.nextFollowUpAt.getTime());
}

export async function listFollowUps(deps: AppDeps, ctx: Ctx, mineOnly: boolean, now = new Date()) {
  return withTenant(deps.db, ctx, async (tx) => {
    const rows = await pendingFollowUps(tx, ctx, mineOnly);
    return {
      followUps: rows.map((v) => ({
        visitId: v.id,
        leadId: v.leadId,
        leadName: `${v.lead.firstName} ${v.lead.lastName}`.trim(),
        companyName: v.lead.companyName,
        assignedTo: v.lead.assignedMember?.user.name ?? null,
        lastOutcome: v.outcome,
        dueAt: v.nextFollowUpAt.toISOString(),
        overdue: v.nextFollowUpAt.getTime() <= now.getTime(),
      })),
    };
  });
}

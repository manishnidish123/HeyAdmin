import { LEAD_STATUSES } from '@hey-agent/shared';
import { withTenant, type Prisma, type Tx } from '@hey-agent/database';
import { statusLabel } from '@hey-agent/sync';
import type { AppDeps } from '../../deps';
import { AppError } from '../../errors';
import { audit } from '../../lib/audit';
import { leadScope, type Ctx } from '../leads/leads.service';
import { pendingFollowUps } from '../leads/visits.service';

export const REPORT_NAMES = [
  'agent-leads',
  'territory-leads',
  'lead-status',
  'visits',
  'follow-ups',
  'sync',
] as const;
export type ReportName = (typeof REPORT_NAMES)[number];

export interface Column {
  key: string;
  label: string;
}
export interface Report {
  name: ReportName;
  title: string;
  columns: Column[];
  rows: Record<string, string | number | boolean | null>[];
  /** True when the row cap was hit. */
  truncated: boolean;
  range: { from: string | null; to: string | null };
}

export interface RangeInput {
  from?: Date | undefined;
  /** Inclusive end of day. */
  to?: Date | undefined;
}

/** Rows shown or exported per report. */
export const ROW_LIMIT = 5000;
const isAdmin = (ctx: Ctx) => ctx.role === 'COMPANY_ADMIN';

const statusColumns: Column[] = LEAD_STATUSES.map((s) => ({ key: s, label: statusLabel(s) }));
const emptyStatusCounts = () => Object.fromEntries(LEAD_STATUSES.map((s) => [s, 0]));

function createdRange(range: RangeInput): Prisma.LeadWhereInput {
  return range.from || range.to
    ? { createdAt: { ...(range.from && { gte: range.from }), ...(range.to && { lte: range.to }) } }
    : {};
}

/** Lead counts per status, grouped by one lead column, for the leads the caller may see. */
async function leadCounts(
  tx: Tx,
  ctx: Ctx,
  range: RangeInput,
  by: 'assignedMemberId' | 'territoryId',
) {
  const grouped = await tx.lead.groupBy({
    by: [by, 'status'],
    where: { ...leadScope(ctx), ...createdRange(range) },
    _count: { _all: true },
  });
  const map = new Map<string | null, Record<string, number>>();
  for (const g of grouped) {
    const key = g[by];
    const row = map.get(key) ?? emptyStatusCounts();
    row[g.status] = g._count._all;
    map.set(key, row);
  }
  return map;
}

const withTotal = (counts: Record<string, number>) => ({
  ...counts,
  total: Object.values(counts).reduce((a, b) => a + b, 0),
});

async function agentLeads(tx: Tx, ctx: Ctx, range: RangeInput) {
  const counts = await leadCounts(tx, ctx, range, 'assignedMemberId');
  const members = await tx.tenantMember.findMany({
    where: {
      tenantId: ctx.tenantId,
      role: 'FIELD_AGENT',
      deletedAt: null,
      ...(isAdmin(ctx) ? {} : { id: ctx.memberId }),
    },
    select: { id: true, user: { select: { name: true } } },
    orderBy: { user: { name: 'asc' } },
  });
  const rows = members.map((m) => ({
    agent: m.user.name,
    ...withTotal(counts.get(m.id) ?? emptyStatusCounts()),
  }));
  // Admins can themselves own leads; show owners that are not field agents too, and unassigned.
  const known = new Set(members.map((m) => m.id));
  for (const [id, c] of counts) {
    if (id && known.has(id)) continue;
    const name = id
      ? ((
          await tx.tenantMember.findFirst({
            where: { id, tenantId: ctx.tenantId },
            select: { user: { select: { name: true } } },
          })
        )?.user.name ?? 'Former member')
      : 'Unassigned';
    rows.push({ agent: name, ...withTotal(c) });
  }
  return {
    title: 'Leads by agent',
    columns: [{ key: 'agent', label: 'Agent' }, ...statusColumns, { key: 'total', label: 'Total' }],
    rows,
  };
}

async function territoryLeads(tx: Tx, ctx: Ctx, range: RangeInput) {
  const counts = await leadCounts(tx, ctx, range, 'territoryId');
  const territories = await tx.territory.findMany({
    where: { tenantId: ctx.tenantId, deletedAt: null },
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
  });
  const rows = territories
    .filter((t) => isAdmin(ctx) || counts.has(t.id))
    .map((t) => ({ territory: t.name, ...withTotal(counts.get(t.id) ?? emptyStatusCounts()) }));
  const none = counts.get(null);
  if (none) rows.push({ territory: 'No territory', ...withTotal(none) });
  return {
    title: 'Leads by territory',
    columns: [
      { key: 'territory', label: 'Territory' },
      ...statusColumns,
      { key: 'total', label: 'Total' },
    ],
    rows,
  };
}

async function leadStatus(tx: Tx, ctx: Ctx, range: RangeInput) {
  const grouped = await tx.lead.groupBy({
    by: ['status'],
    where: { ...leadScope(ctx), ...createdRange(range) },
    _count: { _all: true },
  });
  const by = Object.fromEntries(grouped.map((g) => [g.status, g._count._all]));
  const total = Object.values(by).reduce((a, b) => a + b, 0);
  return {
    title: 'Leads by status',
    columns: [
      { key: 'status', label: 'Status' },
      { key: 'leads', label: 'Leads' },
      { key: 'share', label: 'Share of leads (%)' },
    ],
    rows: LEAD_STATUSES.map((s) => ({
      status: statusLabel(s),
      leads: by[s] ?? 0,
      share: total === 0 ? 0 : Math.round(((by[s] ?? 0) / total) * 1000) / 10,
    })),
  };
}

async function visitsReport(tx: Tx, ctx: Ctx, range: RangeInput) {
  const where: Prisma.VisitWhereInput = {
    tenantId: ctx.tenantId,
    lead: { deletedAt: null },
    ...(isAdmin(ctx) ? {} : { memberId: ctx.memberId }),
    ...(range.from || range.to
      ? {
          visitedAt: { ...(range.from && { gte: range.from }), ...(range.to && { lte: range.to }) },
        }
      : {}),
  };
  const visits = await tx.visit.findMany({
    where,
    select: {
      memberId: true,
      leadId: true,
      nextFollowUpAt: true,
      member: { select: { user: { select: { name: true } } } },
    },
    take: 200_000,
  });
  const byAgent = new Map<
    string,
    { agent: string; visits: number; leads: Set<string>; followUps: number }
  >();
  for (const v of visits) {
    const row = byAgent.get(v.memberId) ?? {
      agent: v.member.user.name,
      visits: 0,
      leads: new Set<string>(),
      followUps: 0,
    };
    row.visits += 1;
    row.leads.add(v.leadId);
    if (v.nextFollowUpAt) row.followUps += 1;
    byAgent.set(v.memberId, row);
  }
  return {
    title: 'Visits by agent',
    columns: [
      { key: 'agent', label: 'Agent' },
      { key: 'visits', label: 'Visits' },
      { key: 'leadsVisited', label: 'Leads visited' },
      { key: 'followUps', label: 'Follow-ups scheduled' },
    ],
    rows: [...byAgent.values()]
      .sort((a, b) => b.visits - a.visits || a.agent.localeCompare(b.agent))
      .map((r) => ({
        agent: r.agent,
        visits: r.visits,
        leadsVisited: r.leads.size,
        followUps: r.followUps,
      })),
  };
}

async function followUps(tx: Tx, ctx: Ctx) {
  const now = Date.now();
  const rows = await pendingFollowUps(tx, ctx, false);
  return {
    title: 'Open follow-ups',
    columns: [
      { key: 'lead', label: 'Lead' },
      { key: 'company', label: 'Company' },
      { key: 'agent', label: 'Assigned to' },
      { key: 'lastOutcome', label: 'Last outcome' },
      { key: 'due', label: 'Due' },
      { key: 'overdue', label: 'Overdue' },
    ],
    rows: rows.map((r) => ({
      lead: `${r.lead.firstName} ${r.lead.lastName}`.trim(),
      company: r.lead.companyName,
      agent: r.lead.assignedMember?.user.name ?? null,
      lastOutcome: r.outcome,
      due: r.nextFollowUpAt.toISOString().slice(0, 10),
      overdue: r.nextFollowUpAt.getTime() <= now,
    })),
  };
}

async function syncReport(tx: Tx, ctx: Ctx) {
  const leads = await tx.lead.findMany({
    where: { tenantId: ctx.tenantId, deletedAt: null, syncStatus: { in: ['FAILED', 'PENDING'] } },
    orderBy: { updatedAt: 'desc' },
    take: ROW_LIMIT + 1,
    select: {
      firstName: true,
      lastName: true,
      companyName: true,
      syncStatus: true,
      lastSyncedAt: true,
      syncJobs: {
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: {
          lastErrorCode: true,
          attempts: true,
          logs: { orderBy: { createdAt: 'desc' }, take: 1, select: { error: true } },
        },
      },
    },
  });
  return {
    title: 'HubSpot sync problems',
    columns: [
      { key: 'lead', label: 'Lead' },
      { key: 'company', label: 'Company' },
      { key: 'status', label: 'Sync status' },
      { key: 'attempts', label: 'Attempts' },
      { key: 'errorCode', label: 'Error code' },
      { key: 'error', label: 'Last error' },
      { key: 'lastSynced', label: 'Last synced' },
    ],
    rows: leads.map((l) => ({
      lead: `${l.firstName} ${l.lastName}`.trim(),
      company: l.companyName,
      status: l.syncStatus === 'FAILED' ? 'Failed' : 'Waiting',
      attempts: l.syncJobs[0]?.attempts ?? 0,
      errorCode: l.syncJobs[0]?.lastErrorCode ?? null,
      error: l.syncJobs[0]?.logs[0]?.error ?? null,
      lastSynced: l.lastSyncedAt?.toISOString().slice(0, 10) ?? null,
    })),
  };
}

const ADMIN_ONLY: ReadonlySet<ReportName> = new Set(['sync']);

/** Runs one report inside the caller's tenant (RLS) and scope (admins: company; agents: own). */
export async function runReport(
  deps: AppDeps,
  ctx: Ctx,
  name: ReportName,
  range: RangeInput,
  options: { exported?: boolean; ip?: string | undefined } = {},
): Promise<Report> {
  if (ADMIN_ONLY.has(name) && !isAdmin(ctx))
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to view this report');

  return withTenant(deps.db, ctx, async (tx) => {
    const built =
      name === 'agent-leads'
        ? await agentLeads(tx, ctx, range)
        : name === 'territory-leads'
          ? await territoryLeads(tx, ctx, range)
          : name === 'lead-status'
            ? await leadStatus(tx, ctx, range)
            : name === 'visits'
              ? await visitsReport(tx, ctx, range)
              : name === 'follow-ups'
                ? await followUps(tx, ctx)
                : await syncReport(tx, ctx);
    const truncated = built.rows.length > ROW_LIMIT;
    const rows = truncated ? built.rows.slice(0, ROW_LIMIT) : built.rows;
    if (options.exported)
      await audit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'report.exported',
        entity: 'report',
        ip: options.ip,
        metadata: { report: name, rows: rows.length },
      });
    return {
      name,
      title: built.title,
      columns: built.columns,
      rows: rows as Report['rows'],
      truncated,
      range: { from: range.from?.toISOString() ?? null, to: range.to?.toISOString() ?? null },
    };
  });
}

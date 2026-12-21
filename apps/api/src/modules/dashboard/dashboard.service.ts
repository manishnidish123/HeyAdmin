import { withTenant, type Database } from '@hey-agent/database';
import type { MemberRole } from '@hey-agent/shared';
import { pendingFollowUps } from '../leads/visits.service';

export interface DashboardData {
  scope: 'company' | 'self';
  tenant: { id: string; name: string };
  counts: {
    agents: number | null;
    pendingInvitations: number | null;
    territories: number | null;
    leads: number;
    visitsThisWeek: number;
    followUpsDue: number;
  };
  leadsByStatus: Record<string, number>;
  recentLeads: {
    id: string;
    name: string;
    companyName: string | null;
    status: string;
    createdAt: string;
  }[];
  hubspot: { connected: boolean; portalId: string | null; failedSyncs: number };
}

const startOfWeek = (now: Date) => new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

/**
 * Dashboard figures. Everything runs inside one tenant-scoped transaction (RLS applies).
 * Company admins see company-wide numbers; field agents see only their own assigned leads and
 * visits, and no staffing or integration figures beyond what they need.
 */
export async function getDashboard(
  db: Database,
  ctx: { tenantId: string; userId: string; memberId: string; role: MemberRole },
  now = new Date(),
): Promise<DashboardData> {
  const { tenantId, userId, memberId, role } = ctx;
  const isAdmin = role === 'COMPANY_ADMIN';
  return withTenant(db, { tenantId, userId }, async (tx) => {
    const leadScope = isAdmin
      ? { tenantId, deletedAt: null }
      : { tenantId, deletedAt: null, assignedMemberId: memberId };
    const visitScope = isAdmin ? { tenantId } : { tenantId, memberId };

    const [tenant, leads, grouped, recent, visitsThisWeek, followUpsDue, installation] =
      await Promise.all([
        tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { id: true, name: true } }),
        tx.lead.count({ where: leadScope }),
        tx.lead.groupBy({ by: ['status'], where: leadScope, _count: { _all: true } }),
        tx.lead.findMany({
          where: leadScope,
          orderBy: { createdAt: 'desc' },
          take: 5,
          select: {
            id: true,
            firstName: true,
            lastName: true,
            companyName: true,
            status: true,
            createdAt: true,
          },
        }),
        tx.visit.count({ where: { ...visitScope, visitedAt: { gte: startOfWeek(now) } } }),
        pendingFollowUps(tx, ctx, !isAdmin).then(
          (rows) => rows.filter((r) => r.nextFollowUpAt.getTime() <= now.getTime()).length,
        ),
        tx.hubSpotInstallation.findFirst({
          where: { tenantId, status: 'ACTIVE' },
          select: { portalId: true },
        }),
      ]);

    const [agents, pendingInvitations, territories, failedSyncs] = isAdmin
      ? await Promise.all([
          tx.tenantMember.count({
            where: { tenantId, status: 'ACTIVE', deletedAt: null, role: 'FIELD_AGENT' },
          }),
          tx.invitation.count({ where: { tenantId, acceptedAt: null, expiresAt: { gt: now } } }),
          tx.territory.count({ where: { tenantId, deletedAt: null } }),
          tx.lead.count({ where: { tenantId, deletedAt: null, syncStatus: 'FAILED' } }),
        ])
      : [null, null, null, 0];

    return {
      scope: isAdmin ? 'company' : 'self',
      tenant,
      counts: { agents, pendingInvitations, territories, leads, visitsThisWeek, followUpsDue },
      leadsByStatus: Object.fromEntries(grouped.map((g) => [g.status, g._count._all])),
      recentLeads: recent.map((l) => ({
        id: l.id,
        name: `${l.firstName} ${l.lastName}`.trim(),
        companyName: l.companyName,
        status: l.status,
        createdAt: l.createdAt.toISOString(),
      })),
      hubspot: {
        connected: installation !== null,
        // Only admins manage the integration; agents just see whether it is connected.
        portalId: isAdmin && installation ? installation.portalId.toString() : null,
        failedSyncs,
      },
    };
  });
}

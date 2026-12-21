import { withPortal, withTenant } from '@hey-agent/database';
import { statusLabel } from '@hey-agent/sync';
import type { AppDeps } from '../../deps';
import { AppError } from '../../errors';
import { reissueClaimToken } from '../hubspot/hubspot.service';

/**
 * Maps a verified HubSpot portal to the company that connected it. The portal ID must come from a
 * verified signature; the lookup only sees that portal's ACTIVE installation (see `withPortal`).
 */
async function tenantForPortal(deps: AppDeps, portalId: bigint) {
  const installation = await withPortal(deps.db, portalId, (tx) =>
    tx.hubSpotInstallation.findFirst({
      where: { portalId, status: 'ACTIVE' },
      select: { tenantId: true },
    }),
  );
  return installation?.tenantId ?? null;
}

const webUrl = (deps: AppDeps, path: string) => new URL(path, deps.env.WEB_URL).toString();

export async function getCard(deps: AppDeps, portalId: bigint, contactId: string) {
  const tenantId = await tenantForPortal(deps, portalId);
  if (!tenantId)
    throw new AppError(404, 'NOT_CONNECTED', 'This HubSpot account is not connected to Hey! Agent');

  return withTenant(deps.db, { tenantId }, async (tx) => {
    const lead = await tx.lead.findFirst({
      where: { tenantId, hubspotContactId: contactId, deletedAt: null },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        companyName: true,
        status: true,
        syncStatus: true,
        lastSyncedAt: true,
        assignedMember: { select: { user: { select: { name: true } } } },
        territory: { select: { name: true } },
        visits: {
          orderBy: { visitedAt: 'desc' },
          take: 5,
          // Visit notes stay inside Hey! Agent; the card shows outcome, date and who visited.
          select: {
            id: true,
            visitedAt: true,
            outcome: true,
            nextFollowUpAt: true,
            member: { select: { user: { select: { name: true } } } },
          },
        },
      },
    });
    if (!lead) return { linked: false as const };

    const nextFollowUpAt = await tx.visit.findFirst({
      where: { tenantId, leadId: lead.id, nextFollowUpAt: { not: null } },
      orderBy: { visitedAt: 'desc' },
      select: { nextFollowUpAt: true },
    });
    const due = lead.visits[0]?.nextFollowUpAt ?? nextFollowUpAt?.nextFollowUpAt ?? null;

    return {
      linked: true as const,
      lead: {
        id: lead.id,
        name: `${lead.firstName} ${lead.lastName}`.trim(),
        companyName: lead.companyName,
        status: statusLabel(lead.status),
        assignedTo: lead.assignedMember?.user.name ?? null,
        territory: lead.territory?.name ?? null,
        syncStatus: lead.syncStatus,
        lastSyncedAt: lead.lastSyncedAt?.toISOString() ?? null,
        openUrl: webUrl(deps, `/app/leads/${lead.id}`),
      },
      nextFollowUp: due ? { dueAt: due.toISOString(), overdue: due.getTime() < Date.now() } : null,
      visits: lead.visits.map((v) => ({
        id: v.id,
        visitedAt: v.visitedAt.toISOString(),
        outcome: v.outcome,
        agent: v.member.user.name,
      })),
    };
  });
}

export async function getHome(deps: AppDeps, portalId: bigint) {
  const tenantId = await tenantForPortal(deps, portalId);
  if (tenantId) {
    return withTenant(deps.db, { tenantId }, async (tx) => {
      const tenant = await tx.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { name: true },
      });
      const counts = await tx.lead.groupBy({
        by: ['syncStatus'],
        where: { tenantId, deletedAt: null },
        _count: { _all: true },
      });
      const by = Object.fromEntries(counts.map((c) => [c.syncStatus, c._count._all]));
      return {
        state: 'connected' as const,
        companyName: tenant.name,
        counts: {
          synced: by.SYNCED ?? 0,
          waiting: by.PENDING ?? 0,
          failed: by.FAILED ?? 0,
          notSynced: by.NOT_SYNCED ?? 0,
        },
        manageUrl: webUrl(deps, '/app/hubspot'),
        leadsUrl: webUrl(deps, '/app/leads'),
      };
    });
  }

  // Installed from the Marketplace but not yet linked to a Hey! Agent workspace?
  const pending = await deps.db.pendingInstallation.findFirst({
    where: { portalId, expiresAt: { gt: new Date() } },
    select: { expiresAt: true },
  });
  if (pending) return { state: 'pending' as const, expiresAt: pending.expiresAt.toISOString() };
  return { state: 'not_connected' as const, signInUrl: webUrl(deps, '/app/hubspot') };
}

/**
 * Hands out a fresh single-use claim link for a waiting Marketplace install. Anyone who opens
 * App Home in this HubSpot account can ask for it, but it only works for a signed-in Hey! Agent
 * admin, expires with the pending install (24 h) and replaces any earlier link.
 */
export async function createClaimLink(deps: AppDeps, portalId: bigint) {
  if (await tenantForPortal(deps, portalId))
    throw new AppError(409, 'ALREADY_CONNECTED', 'This HubSpot account is already connected');
  const token = await reissueClaimToken(deps, portalId);
  if (!token)
    throw new AppError(404, 'NOTHING_PENDING', 'There is no installation waiting to finish');
  // The token travels in the URL fragment so it never reaches a server log.
  return { url: `${webUrl(deps, '/app/hubspot')}#claim=${token}` };
}

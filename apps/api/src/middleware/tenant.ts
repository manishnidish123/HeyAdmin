import type { RequestHandler } from 'express';
import { can, type Action } from '@hey-agent/auth';
import { withTenant, withUser } from '@hey-agent/database';
import { z } from 'zod';
import type { AppDeps } from '../deps';
import { forbidden, notFound, unauthorized } from '../errors';

const tenantIdSchema = z.uuid();

/**
 * Guards every `/t/:tenantId/...` route. The tenant ID in the URL is only a *selector*:
 * it is accepted only if the authenticated user holds an ACTIVE membership in that tenant.
 * Non-members get 404 (not 403) so tenant IDs cannot be probed.
 */
export function tenantAccess({ db }: AppDeps): RequestHandler {
  return async (req, _res, next) => {
    if (!req.auth) throw unauthorized();
    const parsed = tenantIdSchema.safeParse(req.params.tenantId);
    if (!parsed.success) throw notFound();
    const tenantId = parsed.data;
    const userId = req.auth.userId;

    const membership = await withUser(db, userId, (tx) =>
      tx.tenantMember.findFirst({
        where: { tenantId, userId, status: 'ACTIVE', deletedAt: null },
        select: { id: true, role: true },
      }),
    );
    if (!membership) throw notFound();

    const tenant = await withTenant(db, { tenantId, userId }, (tx) =>
      tx.tenant.findUnique({ where: { id: tenantId }, select: { status: true } }),
    );
    if (!tenant) throw notFound();
    if (tenant.status !== 'ACTIVE')
      throw forbidden('TENANT_SUSPENDED', 'This workspace is not active');

    req.tenant = { tenantId, memberId: membership.id, role: membership.role };
    next();
  };
}

/** Backend permission check. UI hiding is cosmetic; this is the enforcement point. */
export function requirePermission(action: Action): RequestHandler {
  return (req, _res, next) => {
    if (!req.tenant) throw unauthorized();
    if (!can(req.tenant.role, action)) throw forbidden();
    next();
  };
}

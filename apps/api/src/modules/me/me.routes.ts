import { Router } from 'express';
import { activeTenantSchema, tokenSchema } from '@hey-agent/shared';
import { withUser } from '@hey-agent/database';
import type { AppDeps } from '../../deps';
import { notFound } from '../../errors';
import { requireAuth } from '../../middleware/session';
import * as agents from '../agents/agents.service';

export function meRoutes(deps: AppDeps): Router {
  const { db } = deps;
  const router = Router();
  router.use(requireAuth);

  router.get('/', async (req, res) => {
    const { userId, sessionId } = req.auth!;
    const [user, session, memberships] = await Promise.all([
      db.user.findUniqueOrThrow({
        where: { id: userId },
        select: { id: true, email: true, name: true, isPlatformAdmin: true },
      }),
      db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { activeTenantId: true } }),
      withUser(db, userId, (tx) =>
        tx.tenantMember.findMany({
          where: { userId, status: 'ACTIVE', deletedAt: null },
          orderBy: { createdAt: 'asc' },
          select: {
            role: true,
            tenant: { select: { id: true, name: true, slug: true, status: true } },
          },
        }),
      ),
    ]);
    res.json({
      user,
      activeTenantId: session.activeTenantId,
      memberships: memberships.map((m) => ({ role: m.role, tenant: m.tenant })),
    });
  });

  // Switching workspace: the target must be one the user is an active member of.
  router.post('/active-tenant', async (req, res) => {
    const { tenantId } = activeTenantSchema.parse(req.body);
    const { userId, sessionId } = req.auth!;
    const membership = await withUser(db, userId, (tx) =>
      tx.tenantMember.findFirst({
        where: { tenantId, userId, status: 'ACTIVE', deletedAt: null },
        select: { id: true },
      }),
    );
    if (!membership) throw notFound();
    await db.session.update({ where: { id: sessionId }, data: { activeTenantId: tenantId } });
    res.json({ activeTenantId: tenantId });
  });

  // Existing account accepts an invitation addressed to its own email.
  router.post('/accept-invitation', async (req, res) => {
    const { token } = tokenSchema.parse(req.body);
    const { tenantId } = await agents.acceptAsSignedInUser(deps, req.auth!.userId, token, {
      ip: req.ip,
    });
    await db.session.update({
      where: { id: req.auth!.sessionId },
      data: { activeTenantId: tenantId },
    });
    res.json({ activeTenantId: tenantId });
  });

  return router;
}

import { Router } from 'express';
import {
  assignLeadSchema,
  createLeadSchema,
  createVisitSchema,
  listLeadsQuerySchema,
  updateLeadSchema,
  updateVisitSchema,
} from '@hey-agent/shared';
import { z } from 'zod';
import type { AppDeps } from '../../deps';
import { notFound } from '../../errors';
import { requirePermission } from '../../middleware/tenant';
import * as leads from './leads.service';
import * as visits from './visits.service';

const uuid = z.uuid();
const parseId = (value: unknown): string => {
  const parsed = uuid.safeParse(value);
  if (!parsed.success) throw notFound();
  return parsed.data;
};
const force = (query: unknown) => (query as { force?: string }).force === 'true';

const ctxOf = (req: Express.Request): leads.Ctx => ({
  tenantId: req.tenant!.tenantId,
  userId: req.auth!.userId,
  memberId: req.tenant!.memberId,
  role: req.tenant!.role,
});
const infoOf = (req: { ip?: string | undefined }) => ({ ip: req.ip });

export function leadsRoutes(deps: AppDeps): Router {
  const router = Router({ mergeParams: true });

  router.get('/', requirePermission('leads:read'), async (req, res) => {
    res.json(await leads.listLeads(deps, ctxOf(req), listLeadsQuerySchema.parse(req.query)));
  });
  router.post('/', requirePermission('leads:write'), async (req, res) => {
    const input = createLeadSchema.parse(req.body);
    res
      .status(201)
      .json(
        await leads.createLead(deps, ctxOf(req), input, { force: force(req.query) }, infoOf(req)),
      );
  });
  router.get('/:id', requirePermission('leads:read'), async (req, res) => {
    res.json(await leads.getLead(deps, ctxOf(req), parseId(req.params.id)));
  });
  router.patch('/:id', requirePermission('leads:write'), async (req, res) => {
    const patch = updateLeadSchema.parse(req.body);
    res.json(
      await leads.updateLead(
        deps,
        ctxOf(req),
        parseId(req.params.id),
        patch,
        { force: force(req.query) },
        infoOf(req),
      ),
    );
  });
  router.post('/:id/assign', requirePermission('leads:assign'), async (req, res) => {
    const { memberId } = assignLeadSchema.parse(req.body);
    res.json(
      await leads.assignLead(deps, ctxOf(req), parseId(req.params.id), memberId, infoOf(req)),
    );
  });
  router.delete('/:id', requirePermission('leads:delete'), async (req, res) => {
    await leads.deleteLead(deps, ctxOf(req), parseId(req.params.id), infoOf(req));
    res.status(204).end();
  });

  router.get('/:id/visits', requirePermission('leads:read'), async (req, res) => {
    res.json(await visits.listVisits(deps, ctxOf(req), parseId(req.params.id)));
  });
  router.post('/:id/visits', requirePermission('visits:write'), async (req, res) => {
    const input = createVisitSchema.parse(req.body);
    res
      .status(201)
      .json(await visits.createVisit(deps, ctxOf(req), parseId(req.params.id), input, infoOf(req)));
  });

  return router;
}

export function visitsRoutes(deps: AppDeps): Router {
  const router = Router({ mergeParams: true });
  router.patch('/:id', requirePermission('visits:write'), async (req, res) => {
    const patch = updateVisitSchema.parse(req.body);
    res.json(
      await visits.updateVisit(deps, ctxOf(req), parseId(req.params.id), patch, infoOf(req)),
    );
  });
  return router;
}

export function followUpsRoutes(deps: AppDeps): Router {
  const router = Router({ mergeParams: true });
  router.get('/', requirePermission('leads:read'), async (req, res) => {
    const mine = (req.query as { mine?: string }).mine === 'true';
    res.json(await visits.listFollowUps(deps, ctxOf(req), mine));
  });
  return router;
}

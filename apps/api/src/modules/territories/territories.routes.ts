import { Router } from 'express';
import { assignAgentSchema, createTerritorySchema, updateTerritorySchema } from '@hey-agent/shared';
import { z } from 'zod';
import type { AppDeps } from '../../deps';
import { notFound } from '../../errors';
import { requirePermission } from '../../middleware/tenant';
import * as service from './territories.service';

const uuid = z.uuid();
const parseId = (value: unknown): string => {
  const parsed = uuid.safeParse(value);
  if (!parsed.success) throw notFound();
  return parsed.data;
};

export function territoriesRoutes(deps: AppDeps): Router {
  const router = Router({ mergeParams: true });
  const ctx = (req: Express.Request): service.Ctx => ({
    tenantId: req.tenant!.tenantId,
    userId: req.auth!.userId,
    memberId: req.tenant!.memberId,
    role: req.tenant!.role,
  });
  const info = (req: { ip?: string | undefined }) => ({ ip: req.ip });

  // Read: admins see every territory, field agents only their assigned ones (service-level).
  router.get('/', requirePermission('territories:read'), async (req, res) => {
    res.json(await service.listTerritories(deps, ctx(req)));
  });
  router.get('/:id', requirePermission('territories:read'), async (req, res) => {
    res.json(await service.getTerritory(deps, ctx(req), parseId(req.params.id)));
  });

  router.post('/', requirePermission('territories:write'), async (req, res) => {
    const input = createTerritorySchema.parse(req.body);
    res.status(201).json(await service.createTerritory(deps, ctx(req), input, info(req)));
  });
  router.patch('/:id', requirePermission('territories:write'), async (req, res) => {
    const patch = updateTerritorySchema.parse(req.body);
    res.json(
      await service.updateTerritory(deps, ctx(req), parseId(req.params.id), patch, info(req)),
    );
  });
  router.delete('/:id', requirePermission('territories:write'), async (req, res) => {
    await service.deleteTerritory(deps, ctx(req), parseId(req.params.id), info(req));
    res.status(204).end();
  });

  router.post('/:id/agents', requirePermission('territories:write'), async (req, res) => {
    const { memberId } = assignAgentSchema.parse(req.body);
    await service.assignAgent(deps, ctx(req), parseId(req.params.id), memberId, info(req));
    res.status(204).end();
  });
  router.delete(
    '/:id/agents/:memberId',
    requirePermission('territories:write'),
    async (req, res) => {
      await service.unassignAgent(
        deps,
        ctx(req),
        parseId(req.params.id),
        parseId(req.params.memberId),
        info(req),
      );
      res.status(204).end();
    },
  );

  return router;
}

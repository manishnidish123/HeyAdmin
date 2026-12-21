import { Router } from 'express';
import { inviteAgentSchema, updateMemberSchema } from '@hey-agent/shared';
import { z } from 'zod';
import type { AppDeps } from '../../deps';
import { notFound } from '../../errors';
import { requirePermission } from '../../middleware/tenant';
import * as service from './agents.service';

const idSchema = z.uuid();
/** A malformed id is just "not found"; never a 400 that distinguishes shapes. */
const parseId = (value: unknown): string => {
  const parsed = idSchema.safeParse(value);
  if (!parsed.success) throw notFound();
  return parsed.data;
};

export function agentsRoutes(deps: AppDeps): Router {
  const router = Router({ mergeParams: true });
  const ctx = (req: Express.Request) => ({
    tenantId: req.tenant!.tenantId,
    userId: req.auth!.userId,
    actorMemberId: req.tenant!.memberId,
  });
  const info = (req: { ip?: string | undefined }) => ({ ip: req.ip });

  router.get('/', requirePermission('agents:read'), async (req, res) => {
    res.json(await service.listAgents(deps, ctx(req)));
  });

  router.post('/invite', requirePermission('agents:write'), async (req, res) => {
    const input = inviteAgentSchema.parse(req.body);
    res.status(201).json(await service.inviteAgent(deps, ctx(req), input, info(req)));
  });

  router.post('/invitations/:id/resend', requirePermission('agents:write'), async (req, res) => {
    res
      .status(201)
      .json(await service.resendInvitation(deps, ctx(req), parseId(req.params.id), info(req)));
  });

  router.delete('/invitations/:id', requirePermission('agents:write'), async (req, res) => {
    await service.revokeInvitation(deps, ctx(req), parseId(req.params.id), info(req));
    res.status(204).end();
  });

  router.patch('/:id', requirePermission('agents:write'), async (req, res) => {
    const patch = updateMemberSchema.parse(req.body);
    res.json(await service.updateMember(deps, ctx(req), parseId(req.params.id), patch, info(req)));
  });

  router.post('/:id/deactivate', requirePermission('agents:write'), async (req, res) => {
    await service.setMemberStatus(deps, ctx(req), parseId(req.params.id), 'DEACTIVATED', info(req));
    res.status(204).end();
  });

  router.post('/:id/activate', requirePermission('agents:write'), async (req, res) => {
    await service.setMemberStatus(deps, ctx(req), parseId(req.params.id), 'ACTIVE', info(req));
    res.status(204).end();
  });

  return router;
}

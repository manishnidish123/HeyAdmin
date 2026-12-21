import { Router } from 'express';
import { onboardingUpdateSchema } from '@hey-agent/shared';
import type { AppDeps } from '../../deps';
import { requirePermission } from '../../middleware/tenant';
import * as service from './onboarding.service';

export function onboardingRoutes({ db }: AppDeps): Router {
  const router = Router({ mergeParams: true });

  router.get('/', requirePermission('onboarding:read'), async (req, res) => {
    const { tenantId } = req.tenant!;
    res.json({ steps: await service.getOnboarding(db, tenantId, req.auth!.userId) });
  });

  router.patch('/', requirePermission('onboarding:write'), async (req, res) => {
    const { step, done } = onboardingUpdateSchema.parse(req.body);
    const { tenantId } = req.tenant!;
    res.json({
      steps: await service.setOnboardingStep(db, tenantId, req.auth!.userId, step, done),
    });
  });

  return router;
}

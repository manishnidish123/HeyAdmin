import { Router } from 'express';
import type { AppDeps } from '../../deps';
import { requirePermission } from '../../middleware/tenant';
import * as service from './dashboard.service';

export function dashboardRoutes({ db }: AppDeps): Router {
  const router = Router({ mergeParams: true });

  // Both roles may open the dashboard; the service narrows the data by role.
  router.get('/', requirePermission('dashboard:read'), async (req, res) => {
    const { tenantId, memberId, role } = req.tenant!;
    res.json(
      await service.getDashboard(db, { tenantId, memberId, role, userId: req.auth!.userId }),
    );
  });

  return router;
}

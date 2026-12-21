import { Router } from 'express';
import { z } from 'zod';
import type { AppDeps } from '../../deps';
import { notFound } from '../../errors';
import { requirePermission } from '../../middleware/tenant';
import type { Ctx } from '../leads/leads.service';
import { toCsv } from './csv';
import { REPORT_NAMES, runReport, type RangeInput } from './reports.service';

const day = z.iso.date();
const querySchema = z
  .object({
    from: day.optional(),
    to: day.optional(),
    format: z.enum(['json', 'csv']).default('json'),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, {
    message: 'from must not be after to',
    path: ['from'],
  });

const ctxOf = (req: Express.Request): Ctx => ({
  tenantId: req.tenant!.tenantId,
  userId: req.auth!.userId,
  memberId: req.tenant!.memberId,
  role: req.tenant!.role,
});

export function reportsRoutes(deps: AppDeps): Router {
  const router = Router({ mergeParams: true });
  router.use(requirePermission('reports:view'));

  router.get('/:name', async (req, res) => {
    const name = z.enum(REPORT_NAMES).safeParse(req.params.name);
    if (!name.success) throw notFound();
    const q = querySchema.parse(req.query);
    const range: RangeInput = {
      from: q.from ? new Date(`${q.from}T00:00:00.000Z`) : undefined,
      to: q.to ? new Date(`${q.to}T23:59:59.999Z`) : undefined,
    };
    const csv = q.format === 'csv';
    const report = await runReport(deps, ctxOf(req), name.data, range, {
      exported: csv,
      ip: req.ip,
    });
    if (!csv) return void res.json(report);

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="heyagent-${name.data}-${new Date().toISOString().slice(0, 10)}.csv"`,
    );
    res.send(toCsv(report.columns, report.rows));
  });
  return router;
}

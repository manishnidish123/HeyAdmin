import { Prisma, withTenant, type Tx } from '@hey-agent/database';
import type { MemberRole } from '@hey-agent/shared';
import type { AppDeps } from '../../deps';
import { AppError, notFound } from '../../errors';
import { audit } from '../../lib/audit';

export interface Ctx {
  tenantId: string;
  userId: string;
  memberId: string;
  role: MemberRole;
}
interface Info {
  ip?: string | undefined;
}

const nameTaken = () =>
  new AppError(409, 'TERRITORY_NAME_TAKEN', 'A territory with this name already exists');

const isUniqueViolation = (err: unknown) =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

const territorySelect = {
  id: true,
  name: true,
  description: true,
  centerLat: true,
  centerLng: true,
  radiusM: true,
  createdAt: true,
  _count: { select: { agents: true, leads: true } },
} satisfies Prisma.TerritorySelect;

type Row = Prisma.TerritoryGetPayload<{ select: typeof territorySelect }>;

const toDto = (t: Row) => ({
  id: t.id,
  name: t.name,
  description: t.description,
  // Decimal -> number so JSON clients get numbers, not strings.
  centerLat: t.centerLat === null ? null : Number(t.centerLat),
  centerLng: t.centerLng === null ? null : Number(t.centerLng),
  radiusM: t.radiusM,
  agentCount: t._count.agents,
  createdAt: t.createdAt.toISOString(),
});

/** Field agents may only see territories they are assigned to; admins see all. */
function visibility(ctx: Ctx): Prisma.TerritoryWhereInput {
  const base: Prisma.TerritoryWhereInput = { tenantId: ctx.tenantId, deletedAt: null };
  return ctx.role === 'COMPANY_ADMIN'
    ? base
    : { ...base, agents: { some: { memberId: ctx.memberId } } };
}

export async function listTerritories(deps: AppDeps, ctx: Ctx) {
  return withTenant(deps.db, ctx, async (tx) => {
    const rows = await tx.territory.findMany({
      where: visibility(ctx),
      orderBy: { name: 'asc' },
      select: territorySelect,
    });
    return { territories: rows.map(toDto) };
  });
}

export async function getTerritory(deps: AppDeps, ctx: Ctx, id: string) {
  return withTenant(deps.db, ctx, async (tx) => {
    const row = await tx.territory.findFirst({
      where: { ...visibility(ctx), id },
      select: {
        ...territorySelect,
        agents: {
          orderBy: { createdAt: 'asc' },
          select: {
            member: {
              select: { id: true, status: true, user: { select: { name: true, email: true } } },
            },
          },
        },
      },
    });
    if (!row) throw notFound();
    const isAdmin = ctx.role === 'COMPANY_ADMIN';
    return {
      ...toDto(row),
      // Colleagues' contact details are an admin matter; agents just see that they are assigned.
      agents: isAdmin
        ? row.agents.map((a) => ({
            memberId: a.member.id,
            name: a.member.user.name,
            email: a.member.user.email,
            status: a.member.status,
          }))
        : [],
    };
  });
}

export async function createTerritory(
  deps: AppDeps,
  ctx: Ctx,
  input: {
    name: string;
    description?: string | null | undefined;
    centerLat?: number | null | undefined;
    centerLng?: number | null | undefined;
    radiusM?: number | null | undefined;
  },
  info: Info,
) {
  try {
    return await withTenant(deps.db, ctx, async (tx) => {
      const created = await tx.territory.create({
        data: {
          tenantId: ctx.tenantId,
          name: input.name,
          description: input.description ?? null,
          centerLat: input.centerLat ?? null,
          centerLng: input.centerLng ?? null,
          radiusM: input.radiusM ?? null,
        },
        select: territorySelect,
      });
      await audit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'territory.created',
        entity: 'territory',
        entityId: created.id,
        ip: info.ip,
      });
      return toDto(created);
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw nameTaken();
    throw err;
  }
}

export async function updateTerritory(
  deps: AppDeps,
  ctx: Ctx,
  id: string,
  patch: Prisma.TerritoryUpdateInput,
  info: Info,
) {
  try {
    return await withTenant(deps.db, ctx, async (tx) => {
      const { count } = await tx.territory.updateMany({
        where: { id, tenantId: ctx.tenantId, deletedAt: null },
        data: patch,
      });
      if (count !== 1) throw notFound();
      await audit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'territory.updated',
        entity: 'territory',
        entityId: id,
        ip: info.ip,
        metadata: { fields: Object.keys(patch).join(',') },
      });
      const row = await tx.territory.findUniqueOrThrow({ where: { id }, select: territorySelect });
      return toDto(row);
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw nameTaken();
    throw err;
  }
}

/**
 * Soft-deletes a territory. Refused while active leads still point at it, so no lead is left in
 * a territory that no longer exists; the admin must reassign them first.
 */
export async function deleteTerritory(deps: AppDeps, ctx: Ctx, id: string, info: Info) {
  await withTenant(deps.db, ctx, async (tx) => {
    const territory = await tx.territory.findFirst({
      where: { id, tenantId: ctx.tenantId, deletedAt: null },
      select: { id: true },
    });
    if (!territory) throw notFound();
    const leads = await tx.lead.count({
      where: { tenantId: ctx.tenantId, territoryId: id, deletedAt: null },
    });
    if (leads > 0)
      throw new AppError(
        409,
        'TERRITORY_HAS_LEADS',
        `This territory still has ${leads} active lead${leads === 1 ? '' : 's'}. Reassign them first.`,
        { leads },
      );
    await tx.agentTerritory.deleteMany({ where: { tenantId: ctx.tenantId, territoryId: id } });
    await tx.territory.update({ where: { id }, data: { deletedAt: new Date() } });
    await audit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'territory.deleted',
      entity: 'territory',
      entityId: id,
      ip: info.ip,
    });
  });
}

async function requireTerritory(tx: Tx, tenantId: string, id: string) {
  const t = await tx.territory.findFirst({
    where: { id, tenantId, deletedAt: null },
    select: { id: true },
  });
  if (!t) throw notFound();
}

/** Assigns an ACTIVE member of this company to a territory. Idempotent. */
export async function assignAgent(
  deps: AppDeps,
  ctx: Ctx,
  territoryId: string,
  memberId: string,
  info: Info,
) {
  await withTenant(deps.db, ctx, async (tx) => {
    await requireTerritory(tx, ctx.tenantId, territoryId);
    const member = await tx.tenantMember.findFirst({
      where: { id: memberId, tenantId: ctx.tenantId, deletedAt: null },
      select: { status: true },
    });
    if (!member) throw notFound();
    if (member.status !== 'ACTIVE')
      throw new AppError(409, 'MEMBER_NOT_ACTIVE', 'Only active members can be assigned');
    const { count } = await tx.agentTerritory.createMany({
      data: [{ tenantId: ctx.tenantId, memberId, territoryId }],
      skipDuplicates: true,
    });
    if (count > 0)
      await audit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'territory.agent_assigned',
        entity: 'territory',
        entityId: territoryId,
        ip: info.ip,
        metadata: { memberId },
      });
  });
}

export async function unassignAgent(
  deps: AppDeps,
  ctx: Ctx,
  territoryId: string,
  memberId: string,
  info: Info,
) {
  await withTenant(deps.db, ctx, async (tx) => {
    await requireTerritory(tx, ctx.tenantId, territoryId);
    const { count } = await tx.agentTerritory.deleteMany({
      where: { tenantId: ctx.tenantId, territoryId, memberId },
    });
    if (count === 0) throw notFound();
    await audit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'territory.agent_unassigned',
      entity: 'territory',
      entityId: territoryId,
      ip: info.ip,
      metadata: { memberId },
    });
  });
}

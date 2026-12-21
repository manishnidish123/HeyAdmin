import { scheduleLeadSync } from '@hey-agent/sync';
import { withTenant, type Prisma, type Tx } from '@hey-agent/database';
import type { CreateLeadInput, ListLeadsQuery, MemberRole } from '@hey-agent/shared';
import type { AppDeps } from '../../deps';
import { AppError, notFound } from '../../errors';
import { audit } from '../../lib/audit';
import { enqueueSync } from '../../lib/sync-enqueue';

export interface Ctx {
  tenantId: string;
  userId: string;
  memberId: string;
  role: MemberRole;
}
interface Info {
  ip?: string | undefined;
}

const isAdmin = (ctx: Ctx) => ctx.role === 'COMPANY_ADMIN';

// ───────────────────────────── Normalisation & DTOs ─────────────────────────────

export const normalizeEmail = (email: string | null | undefined) =>
  email ? email.trim().toLowerCase() : null;
/** Digits only, so "+1 (555) 010-0100" and "15550100100" match. */
export const normalizePhone = (phone: string | null | undefined) => {
  const digits = phone ? phone.replace(/\D/g, '') : '';
  return digits.length > 0 ? digits : null;
};

const leadSelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  companyName: true,
  address: true,
  city: true,
  state: true,
  postalCode: true,
  country: true,
  status: true,
  source: true,
  notes: true,
  syncStatus: true,
  createdAt: true,
  updatedAt: true,
  territory: { select: { id: true, name: true } },
  assignedMember: { select: { id: true, user: { select: { name: true } } } },
} satisfies Prisma.LeadSelect;

type LeadRow = Prisma.LeadGetPayload<{ select: typeof leadSelect }>;

export const toLeadDto = (l: LeadRow) => ({
  id: l.id,
  firstName: l.firstName,
  lastName: l.lastName,
  name: `${l.firstName} ${l.lastName}`.trim(),
  email: l.email,
  phone: l.phone,
  companyName: l.companyName,
  address: l.address,
  city: l.city,
  state: l.state,
  postalCode: l.postalCode,
  country: l.country,
  status: l.status,
  source: l.source,
  notes: l.notes,
  syncStatus: l.syncStatus,
  territory: l.territory,
  assignedTo: l.assignedMember
    ? { id: l.assignedMember.id, name: l.assignedMember.user.name }
    : null,
  createdAt: l.createdAt.toISOString(),
  updatedAt: l.updatedAt.toISOString(),
});

// ───────────────────────────── Access scoping ─────────────────────────────

/** Admins see every active lead; field agents only the ones assigned to them. */
export function leadScope(ctx: Ctx): Prisma.LeadWhereInput {
  const base: Prisma.LeadWhereInput = { tenantId: ctx.tenantId, deletedAt: null };
  return isAdmin(ctx) ? base : { ...base, assignedMemberId: ctx.memberId };
}

/** Returns the lead id if the caller may access it; otherwise 404 (existence is not revealed). */
export async function requireLeadAccess(tx: Tx, ctx: Ctx, id: string): Promise<void> {
  const found = await tx.lead.findFirst({ where: { ...leadScope(ctx), id }, select: { id: true } });
  if (!found) throw notFound();
}

// ───────────────────────────── Reference validation ─────────────────────────────

async function checkTerritory(tx: Tx, ctx: Ctx, territoryId: string): Promise<void> {
  const territory = await tx.territory.findFirst({
    where: {
      id: territoryId,
      tenantId: ctx.tenantId,
      deletedAt: null,
      // A field agent may only file leads under territories they work in.
      ...(isAdmin(ctx) ? {} : { agents: { some: { memberId: ctx.memberId } } }),
    },
    select: { id: true },
  });
  if (!territory) throw new AppError(400, 'INVALID_TERRITORY', 'Choose a territory you can use');
}

async function checkAssignee(tx: Tx, ctx: Ctx, memberId: string): Promise<void> {
  const member = await tx.tenantMember.findFirst({
    where: { id: memberId, tenantId: ctx.tenantId, status: 'ACTIVE', deletedAt: null },
    select: { id: true },
  });
  if (!member)
    throw new AppError(400, 'INVALID_ASSIGNEE', 'Choose an active member of your company');
}

// ───────────────────────────── Duplicate detection ─────────────────────────────

export interface DuplicateCandidate {
  /** Present only when the caller may open the lead. */
  id: string | null;
  name: string;
  companyName: string | null;
  status: string;
  email: string | null;
  phone: string | null;
  assignedTo: string | null;
  matchedOn: ('email' | 'phone')[];
  ownedByYou: boolean;
}

/**
 * Finds active leads with the same normalised email or phone. Field agents must be warned about
 * a duplicate they cannot open, so they get a masked summary (initial only, no contact details).
 */
async function findDuplicates(
  tx: Tx,
  ctx: Ctx,
  emailNorm: string | null,
  phoneNorm: string | null,
  excludeId?: string,
): Promise<DuplicateCandidate[]> {
  const or: Prisma.LeadWhereInput[] = [];
  if (emailNorm) or.push({ emailNormalized: emailNorm });
  if (phoneNorm) or.push({ phoneNormalized: phoneNorm });
  if (or.length === 0) return [];
  const rows = await tx.lead.findMany({
    where: {
      tenantId: ctx.tenantId,
      deletedAt: null,
      OR: or,
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    take: 5,
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      emailNormalized: true,
      phone: true,
      phoneNormalized: true,
      companyName: true,
      status: true,
      assignedMemberId: true,
      assignedMember: { select: { user: { select: { name: true } } } },
    },
  });
  return rows.map((r) => {
    const mine = r.assignedMemberId === ctx.memberId;
    const visible = isAdmin(ctx) || mine;
    const matchedOn: ('email' | 'phone')[] = [];
    if (emailNorm && r.emailNormalized === emailNorm) matchedOn.push('email');
    if (phoneNorm && r.phoneNormalized === phoneNorm) matchedOn.push('phone');
    return {
      id: visible ? r.id : null,
      name: visible
        ? `${r.firstName} ${r.lastName}`.trim()
        : `${r.firstName} ${r.lastName.charAt(0)}.`,
      companyName: r.companyName,
      status: r.status,
      email: visible ? r.email : null,
      phone: visible ? r.phone : null,
      assignedTo: visible ? (r.assignedMember?.user.name ?? null) : null,
      matchedOn,
      ownedByYou: mine,
    };
  });
}

const duplicateError = (candidates: DuplicateCandidate[]) =>
  new AppError(409, 'DUPLICATE_LEAD', 'A lead with the same email or phone already exists', {
    candidates,
  });

// ───────────────────────────── Queries ─────────────────────────────

export async function listLeads(deps: AppDeps, ctx: Ctx, query: ListLeadsQuery) {
  const where: Prisma.LeadWhereInput = { ...leadScope(ctx) };
  if (query.status) where.status = query.status;
  if (query.territoryId) where.territoryId = query.territoryId;
  if (query.agentId && isAdmin(ctx)) where.assignedMemberId = query.agentId;
  if (query.q) {
    const q = query.q;
    const digits = normalizePhone(q);
    where.OR = [
      { firstName: { contains: q, mode: 'insensitive' } },
      { lastName: { contains: q, mode: 'insensitive' } },
      { companyName: { contains: q, mode: 'insensitive' } },
      { email: { contains: q, mode: 'insensitive' } },
      ...(digits && digits.length >= 3 ? [{ phoneNormalized: { contains: digits } }] : []),
    ];
  }
  const orderBy: Prisma.LeadOrderByWithRelationInput[] =
    query.sort === 'name'
      ? [{ lastName: 'asc' }, { firstName: 'asc' }]
      : [{ createdAt: query.sort === 'oldest' ? 'asc' : 'desc' }];

  return withTenant(deps.db, ctx, async (tx) => {
    const [total, rows] = await Promise.all([
      tx.lead.count({ where }),
      tx.lead.findMany({
        where,
        orderBy,
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        select: leadSelect,
      }),
    ]);
    return { items: rows.map(toLeadDto), total, page: query.page, pageSize: query.pageSize };
  });
}

export async function getLead(deps: AppDeps, ctx: Ctx, id: string) {
  return withTenant(deps.db, ctx, async (tx) => {
    const row = await tx.lead.findFirst({ where: { ...leadScope(ctx), id }, select: leadSelect });
    if (!row) throw notFound();
    return toLeadDto(row);
  });
}

// ───────────────────────────── Commands ─────────────────────────────

export async function createLead(
  deps: AppDeps,
  ctx: Ctx,
  input: CreateLeadInput,
  opts: { force: boolean },
  info: Info,
) {
  const { dto, syncJobId } = await withTenant(deps.db, ctx, async (tx) => {
    if (input.territoryId) await checkTerritory(tx, ctx, input.territoryId);

    // Field agents always own what they create; only admins choose another assignee.
    let assignedMemberId: string | null = ctx.memberId;
    if (isAdmin(ctx)) {
      assignedMemberId = input.assignedMemberId ?? null;
      if (assignedMemberId) await checkAssignee(tx, ctx, assignedMemberId);
    }

    const emailNormalized = normalizeEmail(input.email);
    const phoneNormalized = normalizePhone(input.phone);
    if (!opts.force) {
      const dupes = await findDuplicates(tx, ctx, emailNormalized, phoneNormalized);
      if (dupes.length > 0) throw duplicateError(dupes);
    }

    const created = await tx.lead.create({
      data: {
        tenantId: ctx.tenantId,
        createdById: ctx.memberId,
        assignedMemberId,
        territoryId: input.territoryId ?? null,
        firstName: input.firstName,
        lastName: input.lastName,
        email: input.email ?? null,
        emailNormalized,
        phone: input.phone ?? null,
        phoneNormalized,
        companyName: input.companyName ?? null,
        address: input.address ?? null,
        city: input.city ?? null,
        state: input.state ?? null,
        postalCode: input.postalCode ?? null,
        country: input.country ?? null,
        source: input.source ?? null,
        notes: input.notes ?? null,
        status: input.status,
      },
      select: leadSelect,
    });
    await audit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'lead.created',
      entity: 'lead',
      entityId: created.id,
      ip: info.ip,
      metadata: { forcedDuplicate: opts.force },
    });
    const syncJobId = await scheduleLeadSync(tx, ctx.tenantId, created.id);
    return { dto: toLeadDto(created), syncJobId };
  });
  await enqueueSync(deps, ctx.tenantId, syncJobId);
  return dto;
}

type LeadPatch = Partial<Omit<CreateLeadInput, 'status'>> & { status?: CreateLeadInput['status'] };

export async function updateLead(
  deps: AppDeps,
  ctx: Ctx,
  id: string,
  patch: LeadPatch,
  opts: { force: boolean },
  info: Info,
) {
  const { dto, syncJobId } = await withTenant(deps.db, ctx, async (tx) => {
    const current = await tx.lead.findFirst({
      where: { ...leadScope(ctx), id },
      select: { id: true, email: true, phone: true },
    });
    if (!current) throw notFound();

    // Reassigning is an admin decision (POST /:id/assign); agents cannot move leads away or in.
    if (patch.assignedMemberId !== undefined && !isAdmin(ctx))
      throw new AppError(403, 'FORBIDDEN', 'Only an admin can reassign leads');
    if (patch.assignedMemberId) await checkAssignee(tx, ctx, patch.assignedMemberId);
    if (patch.territoryId) await checkTerritory(tx, ctx, patch.territoryId);

    const data: Prisma.LeadUncheckedUpdateInput = {};
    const copy = [
      'firstName',
      'lastName',
      'companyName',
      'address',
      'city',
      'state',
      'postalCode',
      'country',
      'source',
      'notes',
      'status',
      'territoryId',
      'assignedMemberId',
    ] as const;
    for (const key of copy)
      if (patch[key] !== undefined) (data as Record<string, unknown>)[key] = patch[key];

    const emailChanged = patch.email !== undefined;
    const phoneChanged = patch.phone !== undefined;
    if (emailChanged) {
      data.email = patch.email ?? null;
      data.emailNormalized = normalizeEmail(patch.email);
    }
    if (phoneChanged) {
      data.phone = patch.phone ?? null;
      data.phoneNormalized = normalizePhone(patch.phone);
    }
    if ((emailChanged || phoneChanged) && !opts.force) {
      const email = emailChanged ? normalizeEmail(patch.email) : normalizeEmail(current.email);
      const phone = phoneChanged ? normalizePhone(patch.phone) : normalizePhone(current.phone);
      // Only warn about the value(s) being changed, not a pre-existing match on the other one.
      const dupes = await findDuplicates(
        tx,
        ctx,
        emailChanged ? email : null,
        phoneChanged ? phone : null,
        id,
      );
      if (dupes.length > 0) throw duplicateError(dupes);
    }

    await tx.lead.update({ where: { id }, data });
    await audit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'lead.updated',
      entity: 'lead',
      entityId: id,
      ip: info.ip,
      metadata: { fields: Object.keys(patch).join(',') },
    });
    const syncJobId = await scheduleLeadSync(tx, ctx.tenantId, id);
    const row = await tx.lead.findUniqueOrThrow({ where: { id }, select: leadSelect });
    return { dto: toLeadDto(row), syncJobId };
  });
  await enqueueSync(deps, ctx.tenantId, syncJobId);
  return dto;
}

export async function assignLead(
  deps: AppDeps,
  ctx: Ctx,
  id: string,
  memberId: string | null,
  info: Info,
) {
  const { dto, syncJobId } = await withTenant(deps.db, ctx, async (tx) => {
    await requireLeadAccess(tx, ctx, id);
    if (memberId) await checkAssignee(tx, ctx, memberId);
    await tx.lead.update({ where: { id }, data: { assignedMemberId: memberId } });
    await audit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'lead.assigned',
      entity: 'lead',
      entityId: id,
      ip: info.ip,
      metadata: { memberId },
    });
    const syncJobId = await scheduleLeadSync(tx, ctx.tenantId, id);
    const row = await tx.lead.findUniqueOrThrow({ where: { id }, select: leadSelect });
    return { dto: toLeadDto(row), syncJobId };
  });
  await enqueueSync(deps, ctx.tenantId, syncJobId);
  return dto;
}

export async function deleteLead(deps: AppDeps, ctx: Ctx, id: string, info: Info) {
  await withTenant(deps.db, ctx, async (tx) => {
    const { count } = await tx.lead.updateMany({
      where: { id, tenantId: ctx.tenantId, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    if (count !== 1) throw notFound();
    await audit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'lead.deleted',
      entity: 'lead',
      entityId: id,
      ip: info.ip,
    });
  });
}

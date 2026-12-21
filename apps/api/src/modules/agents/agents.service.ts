import { generateToken, hashPassword, hashToken } from '@hey-agent/auth';
import { Prisma, withInvitationToken, withTenant, type Tx } from '@hey-agent/database';
import type { MemberRole } from '@hey-agent/shared';
import type { AppDeps } from '../../deps';
import { AppError, notFound } from '../../errors';
import { invitationMessage } from '../../email/templates';
import { audit } from '../../lib/audit';

const DAY_MS = 24 * 60 * 60 * 1000;
export const INVITATION_TTL_MS = 7 * DAY_MS;
/** Caps outstanding invitations per company (protects the email quota from abuse). */
const MAX_PENDING_INVITATIONS = 50;

const invalidInvitation = () =>
  new AppError(400, 'INVALID_INVITATION', 'This invitation is invalid or has expired');

interface Ctx {
  tenantId: string;
  userId: string;
}

function sendInBackground(
  { email, logger }: AppDeps,
  message: Parameters<AppDeps['email']['send']>[0],
): void {
  email.send(message).catch((err: unknown) => logger.error({ err }, 'failed to send email'));
}

// ───────────────────────────── Listing ─────────────────────────────

export async function listAgents(deps: AppDeps, ctx: Ctx) {
  return withTenant(deps.db, ctx, async (tx) => {
    const [members, invitations] = await Promise.all([
      tx.tenantMember.findMany({
        where: { tenantId: ctx.tenantId, deletedAt: null },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          role: true,
          status: true,
          phone: true,
          createdAt: true,
          user: { select: { name: true, email: true } },
        },
      }),
      tx.invitation.findMany({
        where: { tenantId: ctx.tenantId, acceptedAt: null },
        orderBy: { createdAt: 'desc' },
        select: { id: true, email: true, role: true, expiresAt: true, createdAt: true },
      }),
    ]);
    const now = Date.now();
    return {
      members: members.map((m) => ({
        id: m.id,
        name: m.user.name,
        email: m.user.email,
        role: m.role,
        status: m.status,
        phone: m.phone,
        joinedAt: m.createdAt.toISOString(),
      })),
      invitations: invitations.map((i) => ({
        id: i.id,
        email: i.email,
        role: i.role,
        expiresAt: i.expiresAt.toISOString(),
        expired: i.expiresAt.getTime() <= now,
      })),
    };
  });
}

// ───────────────────────────── Invitations (admin) ─────────────────────────────

/** Creates (or replaces) the pending invitation for `email` and emails the link. */
export async function inviteAgent(
  deps: AppDeps,
  ctx: Ctx,
  input: { email: string; role: MemberRole },
  info: { ip?: string | undefined },
) {
  const token = generateToken();
  const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);
  const { id, tenantName, inviterName } = await withTenant(deps.db, ctx, async (tx) => {
    const existingMember = await tx.tenantMember.findFirst({
      where: {
        tenantId: ctx.tenantId,
        deletedAt: null,
        user: { email: input.email },
      },
      select: { id: true },
    });
    if (existingMember)
      throw new AppError(409, 'ALREADY_MEMBER', 'This person is already on your team');

    const pending = await tx.invitation.count({
      where: { tenantId: ctx.tenantId, acceptedAt: null, expiresAt: { gt: new Date() } },
    });
    if (pending >= MAX_PENDING_INVITATIONS)
      throw new AppError(429, 'TOO_MANY_INVITATIONS', 'Too many pending invitations');

    // Re-inviting replaces the old invitation, so only the newest link works.
    await tx.invitation.deleteMany({
      where: { tenantId: ctx.tenantId, acceptedAt: null, email: input.email },
    });
    const invitation = await tx.invitation.create({
      data: {
        tenantId: ctx.tenantId,
        email: input.email,
        role: input.role,
        tokenHash: hashToken(token),
        expiresAt,
        invitedByUser: ctx.userId,
      },
      select: { id: true },
    });
    const [tenant, inviter] = await Promise.all([
      tx.tenant.findUniqueOrThrow({ where: { id: ctx.tenantId }, select: { name: true } }),
      tx.user.findUniqueOrThrow({ where: { id: ctx.userId }, select: { name: true } }),
    ]);
    await audit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'invitation.created',
      entity: 'invitation',
      entityId: invitation.id,
      ip: info.ip,
      metadata: { role: input.role },
    });
    return { id: invitation.id, tenantName: tenant.name, inviterName: inviter.name };
  });
  sendInBackground(
    deps,
    invitationMessage(
      input.email,
      inviterName,
      tenantName,
      `${deps.env.WEB_URL}/accept-invitation?token=${token}`,
    ),
  );
  return { id, email: input.email, role: input.role, expiresAt: expiresAt.toISOString() };
}

export async function resendInvitation(
  deps: AppDeps,
  ctx: Ctx,
  invitationId: string,
  info: { ip?: string | undefined },
) {
  const existing = await withTenant(deps.db, ctx, (tx) =>
    tx.invitation.findFirst({
      where: { id: invitationId, tenantId: ctx.tenantId, acceptedAt: null },
      select: { email: true, role: true },
    }),
  );
  if (!existing) throw notFound();
  return inviteAgent(deps, ctx, { email: existing.email, role: existing.role }, info);
}

export async function revokeInvitation(
  deps: AppDeps,
  ctx: Ctx,
  invitationId: string,
  info: { ip?: string | undefined },
) {
  await withTenant(deps.db, ctx, async (tx) => {
    const { count } = await tx.invitation.deleteMany({
      where: { id: invitationId, tenantId: ctx.tenantId, acceptedAt: null },
    });
    if (count !== 1) throw notFound();
    await audit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'invitation.revoked',
      entity: 'invitation',
      entityId: invitationId,
      ip: info.ip,
    });
  });
}

// ───────────────────────────── Members (admin) ─────────────────────────────

/** Number of other active admins; used to stop a company locking itself out. */
const otherActiveAdmins = (tx: Tx, tenantId: string, exceptMemberId: string) =>
  tx.tenantMember.count({
    where: {
      tenantId,
      role: 'COMPANY_ADMIN',
      status: 'ACTIVE',
      deletedAt: null,
      id: { not: exceptMemberId },
    },
  });

export async function updateMember(
  deps: AppDeps,
  ctx: Ctx & { actorMemberId: string },
  memberId: string,
  patch: { phone?: string | null | undefined; role?: MemberRole | undefined },
  info: { ip?: string | undefined },
) {
  return withTenant(deps.db, ctx, async (tx) => {
    const member = await tx.tenantMember.findFirst({
      where: { id: memberId, tenantId: ctx.tenantId, deletedAt: null },
      select: { id: true, role: true, status: true },
    });
    if (!member) throw notFound();

    if (patch.role && patch.role !== member.role) {
      if (member.id === ctx.actorMemberId)
        throw new AppError(409, 'CANNOT_CHANGE_OWN_ROLE', 'You cannot change your own role');
      if (
        member.role === 'COMPANY_ADMIN' &&
        member.status === 'ACTIVE' &&
        (await otherActiveAdmins(tx, ctx.tenantId, member.id)) === 0
      )
        throw new AppError(409, 'LAST_ADMIN', 'Your company must keep at least one admin');
    }

    const updated = await tx.tenantMember.update({
      where: { id: memberId },
      data: {
        ...(patch.phone !== undefined ? { phone: patch.phone } : {}),
        ...(patch.role ? { role: patch.role } : {}),
      },
      select: { id: true, role: true, phone: true },
    });
    await audit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'member.updated',
      entity: 'tenant_member',
      entityId: memberId,
      ip: info.ip,
      metadata: { roleChanged: Boolean(patch.role && patch.role !== member.role) },
    });
    return updated;
  });
}

export async function setMemberStatus(
  deps: AppDeps,
  ctx: Ctx & { actorMemberId: string },
  memberId: string,
  status: 'ACTIVE' | 'DEACTIVATED',
  info: { ip?: string | undefined },
) {
  await withTenant(deps.db, ctx, async (tx) => {
    const member = await tx.tenantMember.findFirst({
      where: { id: memberId, tenantId: ctx.tenantId, deletedAt: null },
      select: { id: true, role: true, status: true },
    });
    if (!member) throw notFound();
    if (status === 'DEACTIVATED') {
      if (member.id === ctx.actorMemberId)
        throw new AppError(409, 'CANNOT_DEACTIVATE_SELF', 'You cannot deactivate yourself');
      if (
        member.role === 'COMPANY_ADMIN' &&
        member.status === 'ACTIVE' &&
        (await otherActiveAdmins(tx, ctx.tenantId, member.id)) === 0
      )
        throw new AppError(409, 'LAST_ADMIN', 'Your company must keep at least one admin');
    }
    await tx.tenantMember.update({ where: { id: memberId }, data: { status } });
    await audit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: status === 'ACTIVE' ? 'member.activated' : 'member.deactivated',
      entity: 'tenant_member',
      entityId: memberId,
      ip: info.ip,
    });
  });
}

// ───────────────────────────── Accepting (invitee) ─────────────────────────────

interface FoundInvitation {
  id: string;
  tenantId: string;
  email: string;
  role: MemberRole;
  tenantName: string;
  tenantActive: boolean;
}

/** Looks up a usable invitation by raw token. Same error for unknown, used, expired. */
async function findUsableInvitation(deps: AppDeps, token: string): Promise<FoundInvitation> {
  const hash = hashToken(token);
  const found = await withInvitationToken(deps.db, hash, async (tx) => {
    const inv = await tx.invitation.findUnique({
      where: { tokenHash: hash },
      select: {
        id: true,
        tenantId: true,
        email: true,
        role: true,
        expiresAt: true,
        acceptedAt: true,
        tenant: { select: { name: true, status: true } },
      },
    });
    return inv;
  });
  if (!found || found.acceptedAt || found.expiresAt <= new Date() || !found.tenant)
    throw invalidInvitation();
  return {
    id: found.id,
    tenantId: found.tenantId,
    email: found.email,
    role: found.role,
    tenantName: found.tenant.name,
    tenantActive: found.tenant.status === 'ACTIVE',
  };
}

/** Public preview so the accept page can show who invited you. Token holder only. */
export async function previewInvitation(deps: AppDeps, token: string) {
  const inv = await findUsableInvitation(deps, token);
  const account = await deps.db.user.findUnique({
    where: { email: inv.email },
    select: { id: true },
  });
  return {
    email: inv.email,
    companyName: inv.tenantName,
    role: inv.role,
    hasAccount: account !== null,
  };
}

/** Claims the invitation atomically and creates the membership inside the tenant. */
async function claim(
  deps: AppDeps,
  inv: FoundInvitation,
  userId: string,
  info: { ip?: string | undefined },
): Promise<void> {
  if (!inv.tenantActive) throw invalidInvitation();
  await withTenant(deps.db, { tenantId: inv.tenantId, userId }, async (tx) => {
    // The condition makes claiming atomic: a second concurrent accept matches 0 rows.
    const claimed = await tx.invitation.updateMany({
      where: { id: inv.id, acceptedAt: null, expiresAt: { gt: new Date() } },
      data: { acceptedAt: new Date() },
    });
    if (claimed.count !== 1) throw invalidInvitation();
    const existing = await tx.tenantMember.findFirst({
      where: { tenantId: inv.tenantId, userId },
      select: { id: true },
    });
    if (existing) {
      // Previously deactivated or removed: reinstate with the invited role.
      await tx.tenantMember.update({
        where: { id: existing.id },
        data: { status: 'ACTIVE', deletedAt: null, role: inv.role },
      });
    } else {
      await tx.tenantMember.create({ data: { tenantId: inv.tenantId, userId, role: inv.role } });
    }
    await audit(tx, {
      tenantId: inv.tenantId,
      actorUserId: userId,
      action: 'invitation.accepted',
      entity: 'invitation',
      entityId: inv.id,
      ip: info.ip,
    });
  });
}

/**
 * New user accepts: creates the account (email is proven by possession of the token, so it is
 * marked verified) and joins the company. Existing accounts must use acceptAsSignedInUser.
 */
export async function acceptAsNewUser(
  deps: AppDeps,
  input: { token: string; name: string; password: string },
  info: { ip?: string | undefined },
): Promise<void> {
  const inv = await findUsableInvitation(deps, input.token);
  const passwordHash = await hashPassword(input.password);
  let userId: string;
  try {
    const user = await deps.db.user.create({
      data: {
        email: inv.email,
        name: input.name,
        passwordHash,
        emailVerifiedAt: new Date(),
      },
      select: { id: true },
    });
    userId = user.id;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')
      throw new AppError(
        409,
        'ACCOUNT_EXISTS',
        'An account with this email already exists. Sign in to accept the invitation.',
      );
    throw err;
  }
  try {
    await claim(deps, inv, userId, info);
  } catch (err) {
    // Do not leave an orphan account behind if the claim lost a race.
    await deps.db.user.delete({ where: { id: userId } }).catch(() => undefined);
    throw err;
  }
}

/** Existing user, signed in as the invited address, accepts. */
export async function acceptAsSignedInUser(
  deps: AppDeps,
  userId: string,
  token: string,
  info: { ip?: string | undefined },
): Promise<{ tenantId: string }> {
  const inv = await findUsableInvitation(deps, token);
  const user = await deps.db.user.findUniqueOrThrow({
    where: { id: userId },
    select: { email: true },
  });
  // The invitation is for one address: another signed-in user cannot take it.
  if (user.email !== inv.email)
    throw new AppError(
      403,
      'INVITATION_EMAIL_MISMATCH',
      `This invitation was sent to a different email address. Sign in as ${inv.email}.`,
    );
  await claim(deps, inv, userId, info);
  return { tenantId: inv.tenantId };
}

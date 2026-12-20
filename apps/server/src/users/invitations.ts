// Invitations (P1.17, ADR 0022). The token is 32 random bytes; only its SHA-256 is stored. Every
// function of the cabinet takes a tenant-scoped client, so another clinic's invitation is a 404.
import { randomBytes } from 'node:crypto';
import {
  INVITATION_TTL_DAYS,
  type InvitationStatus,
  type InvitationView,
  type Role,
} from '@medtablo/shared';
import { hashToken } from '../auth/token.js';
import type { Invitation, Prisma } from '../generated/prisma/client.js';
import { AppError } from '../http-errors.js';
import type { ScopedDb } from './service.js';

const DAY_MS = 86_400_000;
const LIST_LIMIT = 100;
/** A clinic cannot flood addresses with mails in our name: new invitations per hour, open ones in all. */
export const INVITATIONS_PER_HOUR = 30;
export const OPEN_INVITATIONS_MAX = 50;

/** Who may hand out which role: nobody above their own rank. */
const RANK: Record<Role, number> = { viewer: 1, editor: 2, admin: 3, owner: 4 };
export const mayGrant = (actor: Role, role: Role): boolean => RANK[role] <= RANK[actor];
/** Roles that `actor` may NOT hand out. */
export const rolesAbove = (actor: Role): Role[] =>
  (Object.keys(RANK) as Role[]).filter((r) => !mayGrant(actor, r));

export type Inviter = { userId: string } | { platformUserId: string };

/**
 * What the rules need from a transaction: both the tenant-scoped client (cabinet) and the plain one
 * (platform, which journals in the same transaction) satisfy it.
 */
export interface InvitationTx {
  invitation: {
    deleteMany(args: { where: Prisma.InvitationWhereInput }): PromiseLike<unknown>;
    count(args: { where: Prisma.InvitationWhereInput }): PromiseLike<number>;
    create(args: { data: Prisma.InvitationUncheckedCreateInput }): PromiseLike<Invitation>;
  };
  user: { count(args: { where: Prisma.UserWhereInput }): PromiseLike<number> };
}

export interface InvitationInput {
  organizationId: string;
  email: string;
  role: Role;
  /** КК-6: already checked by the caller; empty or absent = every branch. */
  branchIds?: string[];
  inviter: Inviter;
  now: Date;
}

const conflict = (code: string, message: string) => new AppError(409, code, message);

/** An invitation nobody used, revoked or let lapse. */
const open = (now: Date) =>
  ({ usedAt: null, revokedAt: null, expiresAt: { gt: now } }) satisfies Prisma.InvitationWhereInput;

export function statusOf(
  row: { usedAt: Date | null; revokedAt: Date | null; expiresAt: Date },
  now: Date,
): InvitationStatus {
  if (row.usedAt) return 'used';
  if (row.revokedAt) return 'revoked';
  return row.expiresAt.getTime() <= now.getTime() ? 'expired' : 'active';
}

export const toView = (
  row: {
    id: string;
    email: string;
    role: Role;
    branchIds: string[];
    expiresAt: Date;
    createdAt: Date;
  } & Parameters<typeof statusOf>[0],
  now: Date,
): InvitationView => ({
  id: row.id,
  email: row.email,
  role: row.role,
  branchIds: row.branchIds,
  status: statusOf(row, now),
  expiresAt: row.expiresAt.toISOString(),
  createdAt: row.createdAt.toISOString(),
});

/**
 * The rules of a new invitation, inside the caller's SERIALIZABLE transaction (a scoped one for the
 * cabinet, the platform's own for the owner invitation). Returns the row and the raw token, which
 * goes into the mail and nowhere else.
 */
export async function issueInvitationIn(tx: InvitationTx, input: InvitationInput) {
  const { organizationId, email, role, inviter, now } = input;
  // A lapsed invitation that would block the new one (same address, or the owner slot) goes away;
  // the others stay in the list as "expired".
  await tx.invitation.deleteMany({
    where: {
      organizationId,
      usedAt: null,
      revokedAt: null,
      expiresAt: { lte: now },
      OR: [{ email }, ...(role === 'owner' ? [{ role: 'owner' as const }] : [])],
    },
  });
  if (role === 'owner') {
    if ((await tx.user.count({ where: { organizationId, role: 'owner' } })) > 0) {
      throw conflict('owner_exists', 'У закладу вже є власник');
    }
    if (
      (await tx.invitation.count({ where: { organizationId, role: 'owner', ...open(now) } })) > 0
    ) {
      throw conflict('owner_invitation_exists', 'Запрошення власника вже надіслано й ще діє');
    }
  }
  if ((await tx.invitation.count({ where: { organizationId, email, ...open(now) } })) > 0) {
    throw conflict('invitation_exists', 'Цю адресу вже запрошено, запрошення ще діє');
  }
  if ((await tx.user.count({ where: { organizationId, email } })) > 0) {
    throw conflict('email_member', 'Користувач з такою поштою вже є в закладі');
  }
  if (
    (await tx.invitation.count({
      where: { organizationId, createdAt: { gt: new Date(now.getTime() - 3_600_000) } },
    })) >= INVITATIONS_PER_HOUR
  ) {
    throw new AppError(
      429,
      'invitation_rate_limited',
      'Забагато запрошень за годину, спробуйте пізніше',
    );
  }
  if (
    (await tx.invitation.count({ where: { organizationId, ...open(now) } })) >= OPEN_INVITATIONS_MAX
  ) {
    throw conflict('too_many_invitations', 'Забагато відкритих запрошень: відкличте зайві');
  }
  const token = randomBytes(32).toString('base64url');
  const row = await tx.invitation.create({
    data: {
      organizationId,
      email,
      role,
      branchIds: input.branchIds ?? [],
      tokenHash: hashToken(token),
      expiresAt: new Date(now.getTime() + INVITATION_TTL_DAYS * DAY_MS),
      ...('userId' in inviter
        ? { invitedByUserId: inviter.userId }
        : { invitedByPlatformUserId: inviter.platformUserId }),
    },
  });
  return { row, token };
}

export async function listInvitations(db: ScopedDb, now: Date): Promise<InvitationView[]> {
  const rows = await db.invitation.findMany({ orderBy: { createdAt: 'desc' }, take: LIST_LIMIT });
  return rows.map((r) => toView(r, now));
}

/** Revokes an open invitation of a rank the actor may hand out; a spent one is not touched. */
export async function revokeInvitation(db: ScopedDb, id: string, actor: Role, now: Date) {
  return db.$transaction(async (tx) => {
    const row = await tx.invitation.findFirst({ where: { id } });
    if (!row) throw new AppError(404, 'not_found', 'Запрошення не знайдено');
    if (!mayGrant(actor, row.role)) throw new AppError(403, 'forbidden', 'Недостатньо прав');
    if (row.usedAt) {
      throw conflict('invitation_used', 'Запрошення вже прийнято: його не можна відкликати');
    }
    await tx.invitation.updateMany({
      where: { id, usedAt: null, revokedAt: null },
      data: { revokedAt: now },
    });
    return toView({ ...row, revokedAt: row.revokedAt ?? now }, now);
  });
}

/** Revokes the open invitations of a user who was deleted, or whose role no longer allows them. */
export async function revokeInvitationsOf(
  tx: { invitation: { updateMany(args: Prisma.InvitationUpdateManyArgs): PromiseLike<unknown> } },
  userId: string,
  now: Date,
  roles?: Role[],
): Promise<void> {
  await tx.invitation.updateMany({
    where: {
      invitedByUserId: userId,
      usedAt: null,
      revokedAt: null,
      ...(roles ? { role: { in: roles } } : {}),
    },
    data: { revokedAt: now },
  });
}

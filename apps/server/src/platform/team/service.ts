// СА-11: the platform team. Every change runs under one advisory lock and re-reads the acting owner
// inside its transaction, so two owners acting against each other cannot leave the platform without
// one. A person who has no password yet (new or reset) is in the "awaiting setup" state of ADR 0023:
// disabled, marker values, and one 30-minute link of which only the hash is stored.
import { randomUUID } from 'node:crypto';
import { revokeSupportAccess } from '../../auth/impersonation.js';
import type { PrismaClient } from '../../db.js';
import type { PlatformRole, Prisma } from '../../generated/prisma/client.js';
import { AppError } from '../../http-errors.js';
import { isUniqueViolation } from '../../tx-errors.js';
import { writePlatformAudit } from '../audit.js';
import { isMvpRole, type PlatformActor, type PlatformMvpRole } from '../roles.js';
import {
  hashSetupToken,
  newSetupToken,
  SETUP_PENDING_MARKER,
  SETUP_TOKEN_TTL_MS,
} from '../setup/pending.js';

/** `pending`: waits for the setup, the link is alive; `link_expired`: it waits, no live link. */
export type TeamState = 'active' | 'disabled' | 'pending' | 'link_expired';

export interface TeamUser {
  id: string;
  email: string;
  name: string;
  role: PlatformRole;
  state: TeamState;
  canImpersonate: boolean;
  lastLoginAt: string | null;
  linkExpiresAt: string | null;
}

export interface TeamChange {
  actor: PlatformActor;
  ip: string;
  reason: string;
}

export interface SetupTicket {
  token: string;
  tokenId: string;
  expiresAt: Date;
}

type Tx = Prisma.TransactionClient;

const SELECT = {
  id: true,
  email: true,
  name: true,
  role: true,
  passwordHash: true,
  disabledAt: true,
  canImpersonate: true,
} as const;
type Row = Prisma.PlatformUserGetPayload<{ select: typeof SELECT }>;

const conflict = (code: string, message: string) => new AppError(409, code, message);
const nothingToChange = () => conflict('nothing_to_change', 'Нічого змінювати: уже так');
const selfForbidden = () =>
  conflict('self_forbidden', 'Власний обліковий запис не можна вимкнути чи скинути');
const emailTaken = () => conflict('email_taken', 'Співробітник із таким email уже є');

const isPending = (u: Pick<Row, 'passwordHash'>) => u.passwordHash === SETUP_PENDING_MARKER;

async function view(db: Tx, rows: Row[], now: Date): Promise<TeamUser[]> {
  const ids = rows.map((r) => r.id);
  const [logins, links] = await Promise.all([
    db.auditLog.groupBy({
      by: ['userId'],
      where: { actorType: 'platform', action: 'login', userId: { in: ids } },
      _max: { createdAt: true },
    }),
    db.platformSetupToken.findMany({
      where: { platformUserId: { in: ids }, usedAt: null, expiresAt: { gt: now } },
      select: { platformUserId: true, expiresAt: true },
    }),
  ]);
  const lastLogin = new Map(logins.map((l) => [l.userId, l._max.createdAt]));
  const linkEnd = new Map(links.map((l) => [l.platformUserId, l.expiresAt]));
  return rows.map((u) => {
    const link = isPending(u) ? linkEnd.get(u.id) : undefined;
    return {
      id: u.id,
      email: u.email,
      name: u.name,
      role: u.role,
      state: isPending(u)
        ? link
          ? 'pending'
          : 'link_expired'
        : u.disabledAt
          ? 'disabled'
          : 'active',
      canImpersonate: u.role === 'owner' || u.canImpersonate,
      lastLoginAt: lastLogin.get(u.id)?.toISOString() ?? null,
      linkExpiresAt: link?.toISOString() ?? null,
    };
  });
}

export async function listTeam(db: PrismaClient, now: Date): Promise<TeamUser[]> {
  // The partner logins are managed on the partner card, not here (ADR 0050).
  const rows = await db.platformUser.findMany({
    where: { role: { not: 'partner' } },
    select: SELECT,
    orderBy: { email: 'asc' },
  });
  return view(db, rows, now);
}

async function viewOne(tx: Tx, id: string, now: Date): Promise<TeamUser> {
  const row = await tx.platformUser.findUniqueOrThrow({ where: { id }, select: SELECT });
  return (await view(tx, [row], now))[0]!;
}

/** Serialises the team changes until the end of the transaction. */
export async function lockTeam(tx: Tx): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('medtablo.platform_team'))`;
}

/** Ending many support sessions of one person takes longer than the default 5 seconds. */
const TEAM_TX_TIMEOUT_MS = 30_000;

/** One team change: the lock, then the actor read again (the guard's answer may be stale by now). */
export function teamTransaction<T>(
  db: PrismaClient,
  actor: PlatformActor,
  work: (tx: Tx) => Promise<T>,
): Promise<T> {
  return db.$transaction(
    async (tx) => {
      await lockTeam(tx);
      const current = await tx.platformUser.findUnique({
        where: { id: actor.id },
        select: { role: true, disabledAt: true },
      });
      if (!current || current.disabledAt || current.role !== 'owner') {
        throw new AppError(403, 'forbidden', 'Недостатньо прав');
      }
      return work(tx);
    },
    { timeout: TEAM_TX_TIMEOUT_MS },
  );
}

async function findTarget(tx: Tx, id: string): Promise<Row> {
  const row = await tx.platformUser.findUnique({ where: { id }, select: SELECT });
  if (!row || row.role === 'partner') {
    throw new AppError(404, 'not_found', 'Співробітника не знайдено');
  }
  return row;
}

/** An active owner may not stop being one unless another active owner remains. */
async function keepAnOwner(tx: Tx, target: Row): Promise<void> {
  if (target.role !== 'owner' || target.disabledAt) return;
  const others = await tx.platformUser.count({
    where: { role: 'owner', disabledAt: null, id: { not: target.id } },
  });
  if (others === 0) {
    throw conflict('last_owner', 'Це останній активний власник платформи');
  }
}

/** Open links stop working. Before the user row is changed: a setup in flight locks in this order. */
export const spendLinks = (tx: Tx, userId: string, now: Date) =>
  tx.platformSetupToken.updateMany({
    where: { platformUserId: userId, usedAt: null },
    data: { usedAt: now },
  });

export async function issueLink(tx: Tx, userId: string, now: Date): Promise<SetupTicket> {
  const token = newSetupToken();
  const expiresAt = new Date(now.getTime() + SETUP_TOKEN_TTL_MS);
  const row = await tx.platformSetupToken.create({
    data: {
      platformUserId: userId,
      tokenHash: hashSetupToken(token),
      createdAt: now,
      expiresAt,
    },
    select: { id: true },
  });
  return { token, tokenId: row.id, expiresAt };
}

/** Platform sessions, support sessions in client cabinets and their tickets. */
export async function endAccess(
  tx: Tx,
  user: Pick<Row, 'id' | 'email'>,
  ip: string,
): Promise<void> {
  await tx.platformSession.deleteMany({ where: { userId: user.id } });
  await revokeSupportAccess(tx, user, ip);
}

const journal = (
  tx: Tx,
  change: TeamChange,
  action: string,
  entityId: string,
  before: object | undefined,
  after: object,
) =>
  writePlatformAudit(tx, {
    ...change,
    action: `platform_user.${action}`,
    entity: 'platform_user',
    entityId,
    ...(before ? { before } : {}),
    after,
  });

export async function addMember(
  db: PrismaClient,
  now: Date,
  change: TeamChange,
  input: { email: string; name: string; role: PlatformMvpRole },
): Promise<{ user: TeamUser; ticket: SetupTicket }> {
  try {
    return await teamTransaction(db, change.actor, async (tx) => {
      const taken = await tx.platformUser.findUnique({
        where: { email: input.email },
        select: { id: true },
      });
      if (taken) throw emailTaken();
      const id = randomUUID();
      await tx.platformUser.create({
        data: {
          id,
          ...input,
          canImpersonate: input.role === 'owner',
          passwordHash: SETUP_PENDING_MARKER,
          totpSecretEnc: SETUP_PENDING_MARKER,
          disabledAt: now,
        },
      });
      const ticket = await issueLink(tx, id, now);
      await journal(tx, change, 'create', id, undefined, {
        ...input,
        linkExpiresAt: ticket.expiresAt,
      });
      return { user: await viewOne(tx, id, now), ticket };
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw emailTaken();
    throw err;
  }
}

export function changeRole(
  db: PrismaClient,
  now: Date,
  change: TeamChange,
  id: string,
  role: PlatformMvpRole,
): Promise<{ user: TeamUser; ticket: SetupTicket | null }> {
  return teamTransaction(db, change.actor, async (tx) => {
    const target = await findTarget(tx, id);
    if (target.role === role) throw nothingToChange();
    await keepAnOwner(tx, target);
    // A link already sent must not give the new role: a live one is replaced. Links first, as in
    // spendLinks(): a setup that was finishing has committed by now and leaves nothing to replace.
    const { count: replaced } = isPending(target)
      ? await tx.platformSetupToken.updateMany({
          where: { platformUserId: id, usedAt: null, expiresAt: { gt: now } },
          data: { usedAt: now },
        })
      : { count: 0 };
    // The cabinet right follows the role: an owner always has it, a new manager must be given it.
    const canImpersonate = role === 'owner';
    await tx.platformUser.update({ where: { id }, data: { role, canImpersonate } });
    if (!canImpersonate) await revokeSupportAccess(tx, target, change.ip);
    const ticket = replaced > 0 ? await issueLink(tx, id, now) : null;
    await journal(
      tx,
      change,
      'role',
      id,
      { role: target.role, canImpersonate: target.canImpersonate },
      { role, canImpersonate, ...(ticket ? { linkExpiresAt: ticket.expiresAt } : {}) },
    );
    return { user: await viewOne(tx, id, now), ticket };
  });
}

export function disableMember(
  db: PrismaClient,
  now: Date,
  change: TeamChange,
  id: string,
): Promise<TeamUser> {
  return teamTransaction(db, change.actor, async (tx) => {
    if (id === change.actor.id) throw selfForbidden();
    const target = await findTarget(tx, id);
    await keepAnOwner(tx, target);
    const { count: links } = await spendLinks(tx, id, now);
    // After the links: a setup that was finishing has committed by now and is disabled here.
    const { count } = await tx.platformUser.updateMany({
      where: { id, disabledAt: null },
      data: { disabledAt: now },
    });
    if (count === 0 && links === 0) throw nothingToChange();
    await endAccess(tx, target, change.ip);
    await journal(
      tx,
      change,
      'disable',
      id,
      { disabled: target.disabledAt !== null },
      { disabled: true },
    );
    return viewOne(tx, id, now);
  });
}

export function enableMember(
  db: PrismaClient,
  now: Date,
  change: TeamChange,
  id: string,
): Promise<TeamUser> {
  return teamTransaction(db, change.actor, async (tx) => {
    const target = await findTarget(tx, id);
    if (isPending(target)) {
      throw conflict(
        'setup_not_finished',
        'Співробітник ще не задав пароль: видайте нове посилання',
      );
    }
    if (!target.disabledAt) throw nothingToChange();
    await tx.platformUser.update({
      where: { id },
      data: { disabledAt: null, failedAttempts: 0, lockedUntil: null },
    });
    await journal(tx, change, 'enable', id, { disabled: true }, { disabled: false });
    return viewOne(tx, id, now);
  });
}

/** Forgets the password and the authenticator, ends every session and issues a new link. */
export function resetMember(
  db: PrismaClient,
  now: Date,
  change: TeamChange,
  id: string,
): Promise<{ user: TeamUser; ticket: SetupTicket }> {
  return teamTransaction(db, change.actor, async (tx) => {
    if (id === change.actor.id) throw selfForbidden();
    const target = await findTarget(tx, id);
    // The setup link works for the supported roles only.
    if (!isMvpRole(target.role)) {
      throw conflict('role_not_supported', 'Спочатку змініть роль на «Власник» чи «Менеджер»');
    }
    await keepAnOwner(tx, target);
    await spendLinks(tx, id, now);
    await tx.platformUser.update({
      where: { id },
      data: {
        passwordHash: SETUP_PENDING_MARKER,
        totpSecretEnc: SETUP_PENDING_MARKER,
        disabledAt: target.disabledAt ?? now,
        lastTotpStep: 0,
        failedAttempts: 0,
        lockedUntil: null,
      },
    });
    await endAccess(tx, target, change.ip);
    const ticket = await issueLink(tx, id, now);
    await journal(
      tx,
      change,
      'reset',
      id,
      { disabled: target.disabledAt !== null },
      { disabled: true, linkExpiresAt: ticket.expiresAt },
    );
    return { user: await viewOne(tx, id, now), ticket };
  });
}

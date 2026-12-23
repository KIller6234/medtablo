// The logins of a partner (ADR 0050): the owner of the platform invites, disables, enables and resets
// them with the same one-time link as the team (ADR 0023). Same lock and the same re-read of the
// acting owner as the team changes (teamTransaction), so these never interleave with them.
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '../../db.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { isForeignKeyViolation, isUniqueViolation } from '../../tx-errors.js';
import { writePlatformAudit } from '../audit.js';
import { notFound, conflict, type Change } from '../clients/context.js';
import { SETUP_PENDING_MARKER } from '../setup/pending.js';
import {
  endAccess,
  issueLink,
  spendLinks,
  teamTransaction,
  type SetupTicket,
} from '../team/service.js';
import { findLocked } from './service.js';

type Tx = Prisma.TransactionClient;

export type PartnerUserState = 'active' | 'disabled' | 'pending';
export interface PartnerUser {
  id: string;
  email: string;
  name: string;
  state: PartnerUserState;
}

const emailTaken = () => conflict('email_taken', 'Користувач із таким email уже є');

const SELECT = {
  id: true,
  email: true,
  name: true,
  disabledAt: true,
  passwordHash: true,
  partnerId: true,
} as const;

const toView = (u: {
  id: string;
  email: string;
  name: string;
  disabledAt: Date | null;
  passwordHash: string;
}): PartnerUser => ({
  id: u.id,
  email: u.email,
  name: u.name,
  state: u.passwordHash === SETUP_PENDING_MARKER ? 'pending' : u.disabledAt ? 'disabled' : 'active',
});

/** A login of THIS partner, or 404: another partner's person and a staff member look the same. */
async function findUser(tx: Tx, partnerId: string, userId: string) {
  const row = await tx.platformUser.findFirst({
    where: { id: userId, partnerId, role: 'partner' },
    select: SELECT,
  });
  if (!row) throw notFound('Користувача не знайдено');
  return row;
}

const journal = (
  tx: Tx,
  change: Change,
  action: string,
  entityId: string,
  partnerId: string,
  before: object | undefined,
  after: object,
) =>
  writePlatformAudit(tx, {
    ...change,
    action: `platform_user.${action}`,
    entity: 'platform_user',
    entityId,
    ...(before ? { before } : {}),
    after: { ...after, partnerId },
  });

export async function addPartnerUser(
  db: PrismaClient,
  now: Date,
  change: Change,
  partnerId: string,
  input: { email: string; name: string },
): Promise<{ user: PartnerUser; ticket: SetupTicket }> {
  try {
    return await teamTransaction(db, change.actor, async (tx) => {
      // Locked, so a parallel delete of the partner waits and cannot turn this into a 500 (FK).
      await findLocked(tx, partnerId);
      if (
        await tx.platformUser.findUnique({ where: { email: input.email }, select: { id: true } })
      ) {
        throw emailTaken();
      }
      const id = randomUUID();
      const row = await tx.platformUser.create({
        data: {
          id,
          ...input,
          role: 'partner',
          partnerId,
          canImpersonate: false,
          passwordHash: SETUP_PENDING_MARKER,
          totpSecretEnc: SETUP_PENDING_MARKER,
          disabledAt: now,
        },
        select: SELECT,
      });
      const ticket = await issueLink(tx, id, now);
      await journal(tx, change, 'create', id, partnerId, undefined, {
        email: input.email,
        name: input.name,
        role: 'partner',
        linkExpiresAt: ticket.expiresAt,
      });
      return { user: toView(row), ticket };
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw emailTaken();
    if (isForeignKeyViolation(err)) throw conflict('partner_gone', 'Партнера щойно видалено');
    throw err;
  }
}

export function disablePartnerUser(
  db: PrismaClient,
  now: Date,
  change: Change,
  partnerId: string,
  userId: string,
): Promise<PartnerUser> {
  return teamTransaction(db, change.actor, async (tx) => {
    const target = await findUser(tx, partnerId, userId);
    const { count: links } = await spendLinks(tx, userId, now);
    const { count } = await tx.platformUser.updateMany({
      where: { id: userId, disabledAt: null },
      data: { disabledAt: now },
    });
    if (count === 0 && links === 0)
      throw conflict('nothing_to_change', 'Нічого змінювати: уже так');
    await endAccess(tx, target, change.ip);
    await journal(
      tx,
      change,
      'disable',
      userId,
      partnerId,
      { disabled: target.disabledAt !== null },
      { disabled: true },
    );
    return toView(await findUser(tx, partnerId, userId));
  });
}

export function enablePartnerUser(
  db: PrismaClient,
  change: Change,
  partnerId: string,
  userId: string,
): Promise<PartnerUser> {
  return teamTransaction(db, change.actor, async (tx) => {
    const target = await findUser(tx, partnerId, userId);
    if (target.passwordHash === SETUP_PENDING_MARKER) {
      throw conflict('setup_not_finished', 'Користувач ще не задав пароль: видайте нове посилання');
    }
    if (!target.disabledAt) throw conflict('nothing_to_change', 'Нічого змінювати: уже так');
    await tx.platformUser.update({
      where: { id: userId },
      data: { disabledAt: null, failedAttempts: 0, lockedUntil: null },
    });
    await journal(tx, change, 'enable', userId, partnerId, { disabled: true }, { disabled: false });
    return toView(await findUser(tx, partnerId, userId));
  });
}

/** Forgets the password and the authenticator, ends the sessions and issues a new link. */
export function resetPartnerUser(
  db: PrismaClient,
  now: Date,
  change: Change,
  partnerId: string,
  userId: string,
): Promise<{ user: PartnerUser; ticket: SetupTicket }> {
  return teamTransaction(db, change.actor, async (tx) => {
    const target = await findUser(tx, partnerId, userId);
    await spendLinks(tx, userId, now);
    await tx.platformUser.update({
      where: { id: userId },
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
    const ticket = await issueLink(tx, userId, now);
    await journal(
      tx,
      change,
      'reset',
      userId,
      partnerId,
      { disabled: target.disabledAt !== null },
      {
        disabled: true,
        linkExpiresAt: ticket.expiresAt,
      },
    );
    return { user: toView(await findUser(tx, partnerId, userId)), ticket };
  });
}

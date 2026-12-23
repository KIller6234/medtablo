// The partners as the platform sees them (СА-10, ADR 0050): list, card, creation, quota and scheme,
// suspension, deletion and the assignment of a client. `db` is the unscoped client. Every change is
// one transaction with its journal row; a partner row is locked FOR UPDATE for the changes that must
// not interleave with a partner's own quota check.
import type { z } from 'zod';
import type { PrismaClient } from '../../db.js';
import type { Partner, Prisma } from '../../generated/prisma/client.js';
import { AppError } from '../../http-errors.js';
import { maskEmail } from '../../mail/index.js';
import { isUniqueViolation } from '../../tx-errors.js';
import { writePlatformAudit } from '../audit.js';
import { conflict, notFound, type Change } from '../clients/context.js';
import { SETUP_PENDING_MARKER as PENDING } from '../setup/pending.js';
import { rateText } from './money.js';
import { usageOf } from './quota.js';
import type * as s from './schemas.js';

type Tx = Prisma.TransactionClient;

const literal = (v: string) => v.replace(/[\\%_]/g, '\\$&');
const nameTaken = () => conflict('partner_name_taken', 'Партнер із такою назвою вже є');

/** What the journal and the screens show of a partner. The contact is masked in the journal. */
const view = (p: Partner) => ({
  id: p.id,
  name: p.name,
  contactEmail: p.contactEmail,
  note: p.note,
  status: p.status,
  maxClients: p.maxClients,
  maxAccesses: p.maxAccesses,
  rateKind: p.rateKind,
  rateBp: p.rateBp,
  rateText: `${rateText(p.rateBp)} %`,
  suspendedAt: p.suspendedAt?.toISOString() ?? null,
  createdAt: p.createdAt.toISOString(),
});
export type PartnerView = ReturnType<typeof view>;

const journalFields = (p: Partner) => ({
  name: p.name,
  contactEmail: p.contactEmail ? maskEmail(p.contactEmail) : '',
  status: p.status,
  maxClients: p.maxClients,
  maxAccesses: p.maxAccesses,
  rateKind: p.rateKind,
  rateBp: p.rateBp,
});

export async function findLocked(tx: Tx, id: string): Promise<Partner> {
  const rows = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM "Partner" WHERE id = ${id} FOR UPDATE`;
  const row = rows.length > 0 ? await tx.partner.findUnique({ where: { id } }) : null;
  if (!row) throw notFound('Партнера не знайдено');
  return row;
}

export async function findPartner(db: PrismaClient | Tx, id: string): Promise<Partner> {
  const row = await db.partner.findUnique({ where: { id } });
  if (!row) throw notFound('Партнера не знайдено');
  return row;
}

export async function listPartners(db: PrismaClient, q: z.output<typeof s.listQuery>) {
  const where: Prisma.PartnerWhereInput = {
    ...(q.status ? { status: q.status } : {}),
    ...(q.search ? { name: { contains: literal(q.search), mode: 'insensitive' } } : {}),
  };
  const [total, rows] = await Promise.all([
    db.partner.count({ where }),
    db.partner.findMany({
      where,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
    }),
  ]);
  const items = await Promise.all(
    rows.map(async (p) => ({
      ...view(p),
      used: await usageOf(db, p.id),
      users: await db.platformUser.count({ where: { partnerId: p.id } }),
    })),
  );
  return { total, page: q.page, pageSize: q.pageSize, items };
}

/** The short list for filters and the assignment form. */
export async function partnerOptions(db: PrismaClient) {
  const rows = await db.partner.findMany({
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true, status: true },
  });
  return { items: rows };
}

export async function partnerCard(db: PrismaClient, id: string) {
  const partner = await findPartner(db, id);
  const [used, users, clients] = await Promise.all([
    usageOf(db, id),
    db.platformUser.findMany({
      where: { partnerId: id },
      orderBy: { email: 'asc' },
      select: { id: true, email: true, name: true, disabledAt: true, passwordHash: true },
    }),
    db.organization.findMany({
      where: { partnerId: id, deletedAt: null },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: 500,
      select: {
        id: true,
        name: true,
        region: true,
        createdAt: true,
        _count: { select: { entitlements: { where: { status: { not: 'closed' } } } } },
      },
    }),
  ]);
  return {
    partner: view(partner),
    used,
    users: users.map((u) => ({
      id: u.id,
      email: u.email,
      name: u.name,
      state: u.passwordHash === PENDING ? 'pending' : u.disabledAt ? 'disabled' : 'active',
    })),
    clients: clients.map(({ _count, ...c }) => ({ ...c, accesses: _count.entitlements })),
  };
}

export async function createPartner(
  db: PrismaClient,
  change: Change,
  body: z.output<typeof s.createPartnerBody>,
) {
  const { reason: _reason, ...data } = body;
  void _reason;
  try {
    return await db.$transaction(async (tx) => {
      const row = await tx.partner.create({ data: { ...data, createdBy: change.actor.id } });
      await writePlatformAudit(tx, {
        ...change,
        action: 'partner.create',
        entity: 'partner',
        entityId: row.id,
        after: journalFields(row),
      });
      return { id: row.id };
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw nameTaken();
    throw err;
  }
}

export async function updatePartner(
  db: PrismaClient,
  change: Change,
  id: string,
  body: z.output<typeof s.updatePartnerBody>,
) {
  const { reason: _reason, ...patch } = body;
  void _reason;
  try {
    await db.$transaction(async (tx) => {
      const before = await findLocked(tx, id);
      const changed = Object.entries(patch).filter(
        ([k, v]) => v !== undefined && before[k as keyof Partner] !== v,
      );
      if (changed.length === 0) throw conflict('nothing_to_change', 'Нічого змінювати: уже так');
      const after = await tx.partner.update({ where: { id }, data: Object.fromEntries(changed) });
      const was = journalFields(before) as Record<string, unknown>;
      const now = journalFields(after) as Record<string, unknown>;
      const keys = Object.keys(now).filter((k) => was[k] !== now[k]);
      await writePlatformAudit(tx, {
        ...change,
        action: 'partner.update',
        entity: 'partner',
        entityId: id,
        before: Object.fromEntries(keys.map((k) => [k, was[k]])),
        after: Object.fromEntries(keys.map((k) => [k, now[k]])),
      });
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw nameTaken();
    throw err;
  }
}

/** Closes the sign-in and every open session of the partner's people at once. The clients stay. */
export async function suspendPartner(db: PrismaClient, change: Change, id: string, now: Date) {
  await db.$transaction(async (tx) => {
    const partner = await findLocked(tx, id);
    if (partner.status === 'suspended') {
      throw conflict('nothing_to_change', 'Нічого змінювати: уже так');
    }
    await tx.partner.update({ where: { id }, data: { status: 'suspended', suspendedAt: now } });
    const { count } = await tx.platformSession.deleteMany({ where: { user: { partnerId: id } } });
    await writePlatformAudit(tx, {
      ...change,
      action: 'partner.suspend',
      entity: 'partner',
      entityId: id,
      before: { status: 'active' },
      after: { status: 'suspended', loginsEnded: count },
    });
  });
}

export async function restorePartner(db: PrismaClient, change: Change, id: string) {
  await db.$transaction(async (tx) => {
    const partner = await findLocked(tx, id);
    if (partner.status === 'active') {
      throw conflict('nothing_to_change', 'Нічого змінювати: уже так');
    }
    await tx.partner.update({ where: { id }, data: { status: 'active', suspendedAt: null } });
    await writePlatformAudit(tx, {
      ...change,
      action: 'partner.restore',
      entity: 'partner',
      entityId: id,
      before: { status: 'suspended' },
      after: { status: 'active' },
    });
  });
}

/** Only a partner with no client (even a deleted one) and no accrual may go: the rest is history. */
export async function deletePartner(db: PrismaClient, change: Change, id: string) {
  await db.$transaction(async (tx) => {
    const partner = await findLocked(tx, id);
    const [clients, accruals] = await Promise.all([
      tx.organization.count({ where: { partnerId: id } }),
      tx.partnerAccrual.count({ where: { partnerId: id } }),
    ]);
    if (clients > 0 || accruals > 0) {
      throw new AppError(
        409,
        'partner_in_use',
        'Партнера з клієнтами чи нарахуваннями видалити не можна: призупиніть його',
        { clients, accruals },
      );
    }
    const users = await tx.platformUser.findMany({
      where: { partnerId: id },
      select: { email: true },
    });
    await tx.platformUser.deleteMany({ where: { partnerId: id } });
    await tx.partner.delete({ where: { id } });
    await writePlatformAudit(tx, {
      ...change,
      action: 'partner.delete',
      entity: 'partner',
      entityId: id,
      before: { ...journalFields(partner), users: users.length },
    });
  });
}

/** Gives a client to a partner, moves it, or (partnerId null) takes it back. The quota is not applied. */
export async function assignClient(
  db: PrismaClient,
  change: Change,
  clientId: string,
  partnerId: string | null,
) {
  await db.$transaction(async (tx) => {
    if (partnerId) {
      const target = await findLocked(tx, partnerId);
      if (target.status !== 'active') {
        throw conflict(
          'partner_suspended',
          'Партнера призупинено: призначити йому клієнта не можна',
        );
      }
    }
    const client = await tx.organization.findFirst({
      where: { id: clientId, deletedAt: null },
      select: { id: true, partnerId: true, name: true },
    });
    if (!client) throw notFound();
    if (client.partnerId === partnerId) {
      throw conflict('nothing_to_change', 'Нічого змінювати: уже так');
    }
    await tx.organization.update({ where: { id: clientId }, data: { partnerId } });
    await writePlatformAudit(tx, {
      ...change,
      action: 'partner.client_assign',
      entity: 'organization',
      entityId: clientId,
      organizationId: clientId,
      before: { partnerId: client.partnerId },
      after: { partnerId },
    });
  });
}

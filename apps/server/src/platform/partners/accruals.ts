// Accruals of discounts and commissions to partners, and the sales report (P6.4, ADR 0050).
// Money is whole kopiykas; the amount is computed here from the partner's scheme AS IT IS NOW and
// frozen in the row; the database recomputes it in a CHECK. Rows are never deleted or edited:
// accrued -> paid, or accrued -> cancelled, once.
import type { z } from 'zod';
import type { PrismaClient } from '../../db.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { writePlatformAudit } from '../audit.js';
import { conflict, notFound, type Change } from '../clients/context.js';
import { kyivDay, nextDay, startOfKyivDay } from '../clients/dates.js';
import { AppError } from '../../http-errors.js';
import { accrualAmountKop } from './money.js';
import { findLocked } from './service.js';
import type * as s from './schemas.js';

type Status = 'accrued' | 'paid' | 'cancelled';

const dayDate = (day: string) => new Date(`${day}T00:00:00.000Z`);

const SELECT = {
  id: true,
  partnerId: true,
  organizationId: true,
  entitlementId: true,
  productCode: true,
  baseKop: true,
  rateKind: true,
  rateBp: true,
  amountKop: true,
  currency: true,
  status: true,
  source: true,
  paymentId: true,
  accruedOn: true,
  reason: true,
  createdAt: true,
  paidAt: true,
  cancelledAt: true,
  organization: { select: { id: true, name: true } },
  partner: { select: { id: true, name: true } },
} satisfies Prisma.PartnerAccrualSelect;
type Row = Prisma.PartnerAccrualGetPayload<{ select: typeof SELECT }>;

/** What a partner sees of its accruals: no reason, payment or access ids, no source. */
const OWN_SELECT = {
  id: true,
  productCode: true,
  baseKop: true,
  rateKind: true,
  rateBp: true,
  amountKop: true,
  currency: true,
  status: true,
  accruedOn: true,
  createdAt: true,
  paidAt: true,
  cancelledAt: true,
  organization: { select: { id: true, name: true, partnerId: true } },
} satisfies Prisma.PartnerAccrualSelect;

const toView = ({ accruedOn, createdAt, paidAt, cancelledAt, ...r }: Row) => ({
  ...r,
  accruedOn: accruedOn.toISOString().slice(0, 10),
  createdAt: createdAt.toISOString(),
  paidAt: paidAt?.toISOString() ?? null,
  cancelledAt: cancelledAt?.toISOString() ?? null,
});
export type AccrualView = ReturnType<typeof toView>;

export async function createAccrual(
  db: PrismaClient,
  clock: () => number,
  change: Change,
  partnerId: string,
  body: z.output<typeof s.accrualBody>,
) {
  const today = kyivDay(clock());
  const accruedOn = body.accruedOn ?? today;
  if (accruedOn > today)
    throw new AppError(400, 'accrued_in_future', 'Дата нарахування в майбутньому');
  return db.$transaction(async (tx) => {
    // Locked: a parallel change of the rate cannot slip between the read and the row.
    const partner = await findLocked(tx, partnerId);
    // The client must be this partner's NOW; a deleted client still counts (its sale is history).
    const client = await tx.organization.findFirst({
      where: { id: body.clientId, partnerId },
      select: { id: true },
    });
    if (!client)
      throw new AppError(400, 'client_not_of_partner', 'Цей клієнт не належить партнеру');
    let productCode: string | null = null;
    if (body.entitlementId) {
      const access = await tx.entitlement.findFirst({
        where: { id: body.entitlementId, organizationId: client.id },
        select: { productCode: true },
      });
      if (!access)
        throw new AppError(400, 'access_not_of_client', 'Цей доступ не належить клієнту');
      productCode = access.productCode;
    }
    const amountKop = accrualAmountKop(body.baseKop, partner.rateBp);
    const row = await tx.partnerAccrual.create({
      data: {
        partnerId,
        organizationId: client.id,
        entitlementId: body.entitlementId,
        productCode,
        baseKop: body.baseKop,
        rateKind: partner.rateKind,
        rateBp: partner.rateBp,
        amountKop,
        source: 'manual',
        accruedOn: dayDate(accruedOn),
        reason: change.reason,
        createdBy: change.actor.id,
      },
      select: { id: true },
    });
    await writePlatformAudit(tx, {
      ...change,
      action: 'partner.accrual_create',
      entity: 'partner_accrual',
      entityId: row.id,
      organizationId: client.id,
      after: {
        partnerId,
        baseKop: body.baseKop,
        rateKind: partner.rateKind,
        rateBp: partner.rateBp,
        amountKop,
        accruedOn,
        entitlementId: body.entitlementId,
      },
    });
    return { id: row.id, amountKop };
  });
}

/** accrued -> paid / cancelled, once. A row that is not `accrued` any more is a 409. */
async function settle(
  db: PrismaClient,
  change: Change,
  now: Date,
  partnerId: string,
  accrualId: string,
  to: 'paid' | 'cancelled',
) {
  await db.$transaction(async (tx) => {
    const row = await tx.partnerAccrual.findFirst({ where: { id: accrualId, partnerId } });
    if (!row) throw notFound('Нарахування не знайдено');
    const marks =
      to === 'paid'
        ? { paidAt: now, paidBy: change.actor.id }
        : { cancelledAt: now, cancelledBy: change.actor.id };
    // Conditional: of two parallel marks only one gets count 1.
    const { count } = await tx.partnerAccrual.updateMany({
      where: { id: accrualId, partnerId, status: 'accrued' },
      data: { status: to, ...marks },
    });
    if (count === 0) {
      throw conflict('accrual_not_open', 'Нарахування вже оплачено або скасовано');
    }
    await writePlatformAudit(tx, {
      ...change,
      action: `partner.accrual_${to}`,
      entity: 'partner_accrual',
      entityId: accrualId,
      organizationId: row.organizationId,
      before: { status: 'accrued' },
      after: { status: to, amountKop: row.amountKop, partnerId },
    });
  });
}

export const markPaid = (
  db: PrismaClient,
  change: Change,
  now: Date,
  partnerId: string,
  id: string,
) => settle(db, change, now, partnerId, id, 'paid');
export const cancelAccrual = (
  db: PrismaClient,
  change: Change,
  now: Date,
  partnerId: string,
  id: string,
) => settle(db, change, now, partnerId, id, 'cancelled');

function accrualWhere(
  partnerId: string,
  q: z.output<typeof s.accrualListQuery>,
): Prisma.PartnerAccrualWhereInput {
  return {
    partnerId,
    ...(q.status ? { status: q.status as Status } : {}),
    ...(q.from || q.to
      ? {
          accruedOn: {
            ...(q.from ? { gte: dayDate(q.from) } : {}),
            ...(q.to ? { lte: dayDate(q.to) } : {}),
          },
        }
      : {}),
  };
}

/** `partnerId` is the session's for a partner and the address's for the platform: never a body. */
export async function listAccruals(
  db: PrismaClient,
  partnerId: string,
  q: z.output<typeof s.accrualListQuery>,
) {
  const where = accrualWhere(partnerId, q);
  const [total, rows] = await Promise.all([
    db.partnerAccrual.count({ where }),
    db.partnerAccrual.findMany({
      where,
      select: SELECT,
      orderBy: [{ accruedOn: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
    }),
  ]);
  return { total, page: q.page, pageSize: q.pageSize, items: rows.map(toView) };
}

/**
 * The partner's own list. An accrual stays with the partner it was made for; when its client was
 * given to another partner since, the row keeps its sums but names no client (the name now belongs
 * to the other partner's business).
 */
export async function listOwnAccruals(
  db: PrismaClient,
  partnerId: string,
  q: z.output<typeof s.accrualListQuery>,
) {
  const where = accrualWhere(partnerId, q);
  const [total, rows] = await Promise.all([
    db.partnerAccrual.count({ where }),
    db.partnerAccrual.findMany({
      where,
      select: OWN_SELECT,
      orderBy: [{ accruedOn: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
    }),
  ]);
  return {
    total,
    page: q.page,
    pageSize: q.pageSize,
    items: rows.map(({ organization, accruedOn, createdAt, paidAt, cancelledAt, ...r }) => ({
      ...r,
      accruedOn: accruedOn.toISOString().slice(0, 10),
      createdAt: createdAt.toISOString(),
      paidAt: paidAt?.toISOString() ?? null,
      cancelledAt: cancelledAt?.toISOString() ?? null,
      organization:
        organization.partnerId === partnerId
          ? { id: organization.id, name: organization.name }
          : null,
    })),
  };
}

export interface Bucket {
  count: number;
  baseKop: number;
  amountKop: number;
}
const empty = (): Bucket => ({ count: 0, baseKop: 0, amountKop: 0 });

/**
 * The report of one partner for a period of Kyiv days (inclusive, both optional): its clients and
 * accesses made, and the accruals by status. A sum is the sum of the rounded rows.
 */
export async function partnerReport(
  db: PrismaClient,
  partnerId: string,
  period: { from?: string | undefined; to?: string | undefined },
) {
  const created: Prisma.DateTimeFilter | undefined =
    period.from || period.to
      ? {
          ...(period.from ? { gte: startOfKyivDay(period.from) } : {}),
          ...(period.to ? { lt: startOfKyivDay(nextDay(period.to)) } : {}),
        }
      : undefined;
  const dated: { gte?: Date; lte?: Date } | undefined =
    period.from || period.to
      ? {
          ...(period.from ? { gte: dayDate(period.from) } : {}),
          ...(period.to ? { lte: dayDate(period.to) } : {}),
        }
      : undefined;
  const [clientsTotal, clientsNew, accesses, groups] = await Promise.all([
    db.organization.count({ where: { partnerId, deletedAt: null } }),
    db.organization.count({
      where: { partnerId, deletedAt: null, ...(created ? { createdAt: created } : {}) },
    }),
    db.entitlement.count({
      where: { organization: { partnerId }, ...(created ? { createdAt: created } : {}) },
    }),
    db.partnerAccrual.groupBy({
      by: ['status'],
      where: { partnerId, ...(dated ? { accruedOn: dated } : {}) },
      _count: { _all: true },
      _sum: { baseKop: true, amountKop: true },
    }),
  ]);
  const accruals: Record<Status, Bucket> = { accrued: empty(), paid: empty(), cancelled: empty() };
  for (const g of groups) {
    accruals[g.status] = {
      count: g._count._all,
      baseKop: g._sum.baseKop ?? 0,
      amountKop: g._sum.amountKop ?? 0,
    };
  }
  return {
    period: { from: period.from ?? null, to: period.to ?? null },
    clients: { total: clientsTotal, created: clientsNew },
    accessesGranted: accesses,
    accruals,
    // What is still owed: accrued and not yet paid or cancelled.
    owedKop: accruals.accrued.amountKop,
  };
}

/** Every partner in one table (the platform's report): same figures per row, plus totals. */
export async function allPartnersReport(
  db: PrismaClient,
  period: { from?: string | undefined; to?: string | undefined },
) {
  const partners = await db.partner.findMany({
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true, status: true, rateKind: true, rateBp: true },
  });
  const items = await Promise.all(
    partners.map(async (p) => ({ partner: p, ...(await partnerReport(db, p.id, period)) })),
  );
  const total = { accrued: empty(), paid: empty(), cancelled: empty() };
  for (const it of items) {
    for (const k of ['accrued', 'paid', 'cancelled'] as const) {
      total[k].count += it.accruals[k].count;
      total[k].baseKop += it.accruals[k].baseKop;
      total[k].amountKop += it.accruals[k].amountKop;
    }
  }
  return { period: { from: period.from ?? null, to: period.to ?? null }, items, total };
}

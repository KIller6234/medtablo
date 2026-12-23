// Access of a client to a product (ДП-2, ДП-3, ДП-8, СА-15, СА-16): grant, status, extension. Each
// change and its journal row are one transaction; the entitlement cache is dropped after the commit.
import type { PrismaClient } from '../../db.js';
import type { Entitlement, Prisma } from '../../generated/prisma/client.js';
import { AppError } from '../../http-errors.js';
import { isUniqueViolation } from '../../tx-errors.js';
import { writePlatformAudit } from '../audit.js';
import { invalidateEntitlements } from '../entitlements/index.js';
import {
  changedMeanwhile,
  conflict,
  findClient,
  notFound,
  sameName,
  type Change,
} from './context.js';
import { addMonths, endOfKyivDay, kyivDay, startOfKyivDay } from './dates.js';
import { dueStatus } from '../status/transitions.js';
import type { ExtendBody, GrantBody, STATUSES } from './schemas.js';

/** An access as the card and the journal show it: the dates also as Kyiv days. */
export const accessView = (e: Entitlement) => ({
  productCode: e.productCode,
  planId: e.planId,
  kind: e.kind,
  status: e.status,
  startsOn: kyivDay(e.startsAt),
  endsOn: e.endsAt ? kyivDay(e.endsAt) : null,
  endsAt: e.endsAt?.toISOString() ?? null,
  limits: e.limits,
  options: e.options,
  branchIds: e.branchIds,
  priceKop: e.priceKop,
  discountPct: e.discountPct,
  note: e.note,
});

const closed = () =>
  conflict(
    'entitlement_closed_final',
    'Закритий доступ остаточний: створіть новий доступ для цього клієнта',
  );

export async function grantAccess(
  db: PrismaClient,
  clock: () => number,
  change: Change,
  organizationId: string,
  body: GrantBody,
  /** Runs inside the transaction before the row is made (the quota of a partner, ADR 0050). */
  inTx?: (tx: Prisma.TransactionClient) => Promise<void>,
) {
  if (body.endsOn !== null && body.endsOn < kyivDay(clock())) {
    throw new AppError(400, 'end_in_past', 'Дата кінця вже минула');
  }
  const branchIds = [...new Set(body.branchIds)];
  let id: string;
  try {
    id = await db.$transaction(async (tx) => {
      await findClient(tx, organizationId);
      await inTx?.(tx);
      const product = await tx.product.findUnique({ where: { code: body.productCode } });
      if (product?.status !== 'on_sale') {
        throw conflict('product_not_on_sale', 'Цей продукт не продається');
      }
      if (body.planId) {
        const plan = await tx.plan.findUnique({ where: { id: body.planId } });
        if (!plan?.productCodes.includes(body.productCode)) {
          throw new AppError(400, 'unknown_plan', 'Такого тарифу для продукту немає');
        }
      }
      const own = await tx.branch.count({ where: { organizationId, id: { in: branchIds } } });
      if (own !== branchIds.length) {
        throw new AppError(400, 'unknown_branch', 'Філія не належить цьому клієнту');
      }
      const row = await tx.entitlement.create({
        data: {
          organizationId,
          productCode: body.productCode,
          planId: body.planId,
          kind: body.kind,
          status: body.status,
          startsAt: startOfKyivDay(body.startsOn),
          endsAt: body.endsOn === null ? null : endOfKyivDay(body.endsOn),
          limits: body.limits,
          options: [...new Set(body.options)],
          branchIds,
          priceKop: body.priceKop,
          discountPct: body.discountPct,
          note: body.note,
          createdBy: change.actor.id,
        },
      });
      await writePlatformAudit(tx, {
        ...change,
        action: 'entitlement.grant',
        entity: 'entitlement',
        entityId: row.id,
        organizationId,
        after: accessView(row),
      });
      return row.id;
    });
  } catch (err) {
    // "Entitlement_open_key": at most one open access per product.
    if (isUniqueViolation(err)) {
      throw conflict('access_exists', 'У клієнта вже є відкритий доступ до цього продукту');
    }
    throw err;
  }
  invalidateEntitlements(organizationId);
  return { id };
}

export async function changeStatus(
  db: PrismaClient,
  change: Change,
  organizationId: string,
  entitlementId: string,
  status: (typeof STATUSES)[number],
  clock: () => number = Date.now,
  /** Required for `closed` (ADR 0038): the exact name of the client. */
  confirmName?: string,
) {
  await db.$transaction(async (tx) => {
    const client = await findClient(tx, organizationId);
    if (status === 'closed' && (confirmName === undefined || !sameName(confirmName, client.name))) {
      throw new AppError(400, 'confirm_name_mismatch', 'Назва клієнта введена неточно');
    }
    const where = { id: entitlementId, organizationId };
    const row = await tx.entitlement.findFirst({ where });
    if (!row) throw notFound('Доступ не знайдено');
    if (row.status === 'closed') throw closed();
    if (row.status === status) throw conflict('status_unchanged', 'Статус уже такий');
    // A status the daily job would move away from at once (the end date is past): extend first.
    if (row.endsAt && dueStatus({ status, endsAt: row.endsAt }, clock()) !== null) {
      throw conflict(
        'end_in_past',
        'Строк доступу вже закінчився: спочатку продовжте строк, потім змінюйте статус',
      );
    }
    if (row.kind === 'no_subscription' && (status === 'trial' || status === 'past_due')) {
      throw conflict('status_needs_term', 'Доступ без підписки не має строку для цього статусу');
    }
    const { count } = await tx.entitlement.updateMany({
      where: { ...where, status: row.status },
      data: { status },
    });
    if (count !== 1) throw changedMeanwhile();
    await writePlatformAudit(tx, {
      ...change,
      action: 'entitlement.status',
      entity: 'entitlement',
      entityId: entitlementId,
      organizationId,
      before: { productCode: row.productCode, status: row.status },
      after: { productCode: row.productCode, status },
    });
  });
  invalidateEntitlements(organizationId);
}

/**
 * СА-16: from the current end while it is in the future, otherwise from today; the access becomes
 * active. Closed accesses and accesses without a subscription are not extended.
 */
export async function extendAccess(
  db: PrismaClient,
  clock: () => number,
  change: Change,
  organizationId: string,
  entitlementId: string,
  body: ExtendBody,
) {
  const endsOn = await db.$transaction(async (tx) => {
    await findClient(tx, organizationId);
    const where = { id: entitlementId, organizationId };
    const row = await tx.entitlement.findFirst({ where });
    if (!row) throw notFound('Доступ не знайдено');
    if (row.status === 'closed') throw closed();
    if (!row.endsAt) {
      throw conflict('no_term', 'Доступ без підписки безстроковий: продовжувати нічого');
    }
    if (row.endsAt.getTime() !== Date.parse(body.currentEndsAt)) throw changedMeanwhile();
    const now = clock();
    const base = kyivDay(row.endsAt.getTime() > now ? row.endsAt : now);
    const day = body.until ?? addMonths(base, body.months!);
    if (day <= base) {
      throw new AppError(400, 'date_not_later', 'Нова дата має бути пізнішою за поточну');
    }
    const endsAt = endOfKyivDay(day);
    const { count } = await tx.entitlement.updateMany({
      where: { ...where, status: row.status, endsAt: row.endsAt },
      data: { endsAt, status: 'active' },
    });
    if (count !== 1) throw changedMeanwhile();
    const snapshot = (status: string, end: Date) => ({
      productCode: row.productCode,
      status,
      endsOn: kyivDay(end),
    });
    await writePlatformAudit(tx, {
      ...change,
      action: 'entitlement.extend',
      entity: 'entitlement',
      entityId: entitlementId,
      organizationId,
      before: snapshot(row.status, row.endsAt),
      after: snapshot('active', endsAt),
    });
    return day;
  });
  invalidateEntitlements(organizationId);
  return { endsOn };
}

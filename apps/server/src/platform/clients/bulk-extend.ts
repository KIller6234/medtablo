// ДП-8: extend the access of a group of clients. Every client is its own transaction (an access
// closed meanwhile or a missing client skips that client only); each success has its journal row
// `entitlement.extend`, and the whole request one summary row `entitlement.bulk_extend`.
import type { PrismaClient } from '../../db.js';
import { AppError } from '../../http-errors.js';
import { writePlatformAudit } from '../audit.js';
import { invalidateEntitlements } from '../entitlements/index.js';
import { changedMeanwhile, type Change } from './context.js';
import { addMonths, endOfKyivDay, kyivDay } from './dates.js';
import type { BulkExtendBody } from './schemas.js';

export type BulkReason =
  | 'not_found'
  | 'no_access'
  | 'entitlement_closed_final'
  | 'trial_skipped'
  | 'no_term'
  | 'date_not_later'
  | 'write_conflict'
  | 'already_done';

export type BulkResult =
  | { clientId: string; status: 'ok'; endsOn: string }
  | { clientId: string; status: 'skipped'; code: BulkReason };

class Skip extends Error {
  constructor(readonly code: BulkReason) {
    super(code);
  }
}

async function extendOne(
  db: PrismaClient,
  clock: () => number,
  change: Change,
  body: BulkExtendBody,
  organizationId: string,
): Promise<BulkResult> {
  try {
    const endsOn = await db.$transaction(async (tx) => {
      const org = await tx.organization.findFirst({
        where: { id: organizationId, deletedAt: null },
        select: { id: true },
      });
      if (!org) throw new Skip('not_found');
      // Equal requests for one client queue here: the check below must see the commit of the one
      // before it, otherwise both pass it and the date moves twice (read committed).
      await tx.$queryRaw`SELECT id FROM "Organization" WHERE id = ${organizationId} FOR UPDATE`;
      // The same attempt repeated: this client was already extended by it.
      const done = await tx.auditLog.count({
        where: {
          organizationId,
          actorType: 'platform',
          action: 'entitlement.extend',
          after: { path: ['bulkId'], equals: body.requestId },
        },
      });
      if (done > 0) throw new Skip('already_done');
      const rows = await tx.entitlement.findMany({
        where: { organizationId, productCode: body.productCode },
        orderBy: { createdAt: 'desc' },
      });
      const row = rows.find((r) => r.status !== 'closed');
      if (!row) throw new Skip(rows.length > 0 ? 'entitlement_closed_final' : 'no_access');
      // A trial is not a paid access: it is extended only when the operator asked for it.
      if (row.status === 'trial' && !body.includeTrial) throw new Skip('trial_skipped');
      if (!row.endsAt) throw new Skip('no_term');
      const now = clock();
      const base = kyivDay(row.endsAt.getTime() > now ? row.endsAt : now);
      const day = body.until ?? addMonths(base, body.months!);
      if (day <= base) throw new Skip('date_not_later');
      const endsAt = endOfKyivDay(day);
      // Extending a trial is not making it paid: it stays a trial, only the end moves.
      const status = row.status === 'trial' ? 'trial' : 'active';
      const { count } = await tx.entitlement.updateMany({
        where: { id: row.id, organizationId, status: row.status, endsAt: row.endsAt },
        data: { endsAt, status },
      });
      if (count !== 1) throw changedMeanwhile();
      await writePlatformAudit(tx, {
        ...change,
        action: 'entitlement.extend',
        entity: 'entitlement',
        entityId: row.id,
        organizationId,
        before: {
          productCode: row.productCode,
          status: row.status,
          endsOn: kyivDay(row.endsAt),
        },
        after: {
          productCode: row.productCode,
          status,
          endsOn: day,
          bulkId: body.requestId,
        },
      });
      return day;
    });
    invalidateEntitlements(organizationId);
    return { clientId: organizationId, status: 'ok', endsOn };
  } catch (err) {
    if (err instanceof Skip) return { clientId: organizationId, status: 'skipped', code: err.code };
    if (err instanceof AppError && err.code === 'write_conflict') {
      return { clientId: organizationId, status: 'skipped', code: 'write_conflict' };
    }
    throw err;
  }
}

export async function bulkExtend(
  db: PrismaClient,
  clock: () => number,
  change: Change,
  body: BulkExtendBody,
  onChanged: (organizationId: string) => Promise<void>,
) {
  if (body.until !== undefined && body.until < kyivDay(clock())) {
    throw new AppError(400, 'end_in_past', 'Дата кінця вже минула');
  }
  const ids = [...new Set(body.clientIds)];
  const results: BulkResult[] = [];
  // The summary is written even when the request breaks off (`aborted`): the rows of the clients
  // that were extended before are already in the journal.
  let aborted = true;
  try {
    for (const id of ids) {
      const result = await extendOne(db, clock, change, body, id);
      if (result.status === 'ok') {
        try {
          await onChanged(id);
        } catch {
          // The extension is committed; a failed notification must not break the others (the
          // boards and the entitlement cache catch up within their own refresh).
        }
      }
      results.push(result);
    }
    aborted = false;
  } finally {
    const write = writeSummary(db, change, body, ids.length, results, aborted);
    if (aborted) await write.catch(() => undefined);
    else await write;
  }
  const ok = results.filter((r) => r.status === 'ok').length;
  return { total: ids.length, ok, skipped: ids.length - ok, results };
}

/** Counters and the skipped clients only: the extended ones have their own rows. */
function writeSummary(
  db: PrismaClient,
  change: Change,
  body: BulkExtendBody,
  requested: number,
  results: readonly BulkResult[],
  aborted: boolean,
): Promise<void> {
  const skipped = results.filter(
    (r): r is Extract<BulkResult, { status: 'skipped' }> => r.status === 'skipped',
  );
  // A repeat that only found everything done changes nothing: no second summary.
  const repeat =
    results.length > 0 &&
    skipped.length === results.length &&
    skipped.every((r) => r.code === 'already_done');
  if (!aborted && repeat) return Promise.resolve();
  return db.$transaction((tx) =>
    writePlatformAudit(tx, {
      ...change,
      action: 'entitlement.bulk_extend',
      entity: 'bulk_extension',
      entityId: body.requestId,
      after: {
        productCode: body.productCode,
        includeTrial: body.includeTrial,
        ...(body.until ? { until: body.until } : { months: body.months }),
        requested,
        processed: results.length,
        ok: results.length - skipped.length,
        skipped: skipped.length,
        aborted,
        skippedClients: skipped.map((r) => ({ clientId: r.clientId, code: r.code })),
      },
    }),
  );
}

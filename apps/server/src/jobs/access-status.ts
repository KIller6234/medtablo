// The daily status job (ДП-3, ADR 0021): moves lapsed accesses along trial|active -> past_due ->
// suspended (-> closed, only when configured). Safe to run any number of times and from several
// processes at once: each move is an `updateMany` conditioned on the status and end date that were
// read, so a second process (or a manual change in between) makes it a no-op, and the journal row
// is written in the same transaction as the move. Alerts never depend on it.
import type { FastifyInstance } from 'fastify';
import type { Config } from '../config.js';
import type { PrismaClient } from '../db.js';
import type { EntitlementStatus } from '../generated/prisma/enums.js';
import { kyivDay, nextDay, startOfKyivDay } from '../platform/clients/dates.js';
import { invalidateEntitlements } from '../platform/entitlements/index.js';
import {
  DEFAULT_SCHEDULE,
  dueStatus,
  type ScheduleOptions,
} from '../platform/status/transitions.js';
import { createLoop } from './poller.js';

export const AUTO_STATUS_ACTION = 'entitlement.status_auto';
const RUN_AT_MINUTES = 5;
const MORE_WAITING_DELAY_MS = 60_000;
const START_DELAY_MS = 60_000;

export interface AccessStatusRunOptions extends Partial<ScheduleOptions> {
  db: PrismaClient;
  clock?: () => number;
  /** Limit the pass to these clients (an operator fixing one client; tests on a shared database). */
  organizationIds?: readonly string[];
  /** Rows read per page. */
  batchSize?: number;
  /** Rows moved per run: the rest waits for the next run (reported as `more`). */
  maxPerRun?: number;
  onChanged?: (organizationId: string) => void;
  onError?: (err: unknown) => void;
  /** Test seam: runs between the read of a row and its update. */
  beforeUpdate?: () => Promise<void>;
}

export interface AccessStatusResult {
  changed: number;
  skipped: number;
  failed: number;
  more: boolean;
}

const REASON: Record<string, string> = {
  past_due: 'Автоматично: строк доступу закінчився',
  suspended: 'Автоматично: пільговий період після закінчення строку минув',
  closed: 'Автоматично: доступ призупинено довше за встановлений строк',
};

/** One pass over every lapsed access; the function the tests and the schedule both call. */
export async function runAccessStatusJob(o: AccessStatusRunOptions): Promise<AccessStatusResult> {
  const { db, clock = Date.now, batchSize = 200, maxPerRun = 1000 } = o;
  const schedule: ScheduleOptions = {
    graceDays: o.graceDays ?? DEFAULT_SCHEDULE.graceDays,
    autoCloseAfterDays:
      o.autoCloseAfterDays === undefined
        ? DEFAULT_SCHEDULE.autoCloseAfterDays
        : o.autoCloseAfterDays,
  };
  const now = clock();
  const statuses: EntitlementStatus[] = ['trial', 'active', 'past_due'];
  if (schedule.autoCloseAfterDays !== null) statuses.push('suspended');
  const result: AccessStatusResult = { changed: 0, skipped: 0, failed: 0, more: false };

  let cursor: string | undefined;
  for (;;) {
    const page = await db.entitlement.findMany({
      where: {
        kind: 'subscription',
        status: { in: statuses },
        endsAt: { lt: new Date(now) },
        organization: { deletedAt: null },
        ...(o.organizationIds ? { organizationId: { in: [...o.organizationIds] } } : {}),
      },
      orderBy: { id: 'asc' },
      take: batchSize,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, organizationId: true, productCode: true, status: true, endsAt: true },
    });
    for (const row of page) {
      const to = dueStatus(row, now, schedule);
      if (!to) continue;
      if (result.changed >= maxPerRun) {
        result.more = true;
        return result;
      }
      try {
        await o.beforeUpdate?.();
        const moved = await db.$transaction(async (tx) => {
          const { count } = await tx.entitlement.updateMany({
            where: { id: row.id, status: row.status, endsAt: row.endsAt, kind: 'subscription' },
            data: { status: to },
          });
          if (count !== 1) return false;
          await tx.auditLog.create({
            data: {
              actorType: 'system',
              actor: 'system',
              organizationId: row.organizationId,
              action: AUTO_STATUS_ACTION,
              entity: 'entitlement',
              entityId: row.id,
              before: { productCode: row.productCode, status: row.status },
              after: { productCode: row.productCode, status: to },
              reason: REASON[to]!,
            },
          });
          return true;
        });
        if (moved) {
          result.changed += 1;
          invalidateEntitlements(row.organizationId);
          o.onChanged?.(row.organizationId);
        } else {
          result.skipped += 1;
        }
      } catch (err) {
        result.failed += 1;
        o.onError?.(err);
      }
    }
    if (page.length < batchSize) return result;
    cursor = page[page.length - 1]!.id;
  }
}

/** Milliseconds until the next 00:05 of Europe/Kyiv (strictly later than now). */
export function msUntilNextRun(now: number): number {
  const today = startOfKyivDay(kyivDay(now)).getTime() + RUN_AT_MINUTES * 60_000;
  const next =
    today > now ? today : startOfKyivDay(nextDay(kyivDay(now))).getTime() + RUN_AT_MINUTES * 60_000;
  return next - now;
}

/** A job that has not succeeded for this long is reported as stale by the health endpoint. */
export const STALE_AFTER_MS = 26 * 3_600_000;

export interface JobHealth {
  enabled: boolean;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  stale: boolean;
}

/** In-memory record of the runs (per process, no database): what `/api/health` reports. */
export function createJobMonitor(enabled: boolean, clock: () => number = Date.now) {
  const startedAt = clock();
  let lastRunAt: number | null = null;
  let lastSuccessAt: number | null = null;
  const iso = (at: number | null) => (at === null ? null : new Date(at).toISOString());
  return {
    record(ok: boolean): void {
      lastRunAt = clock();
      if (ok) lastSuccessAt = lastRunAt;
    },
    snapshot(): JobHealth {
      return {
        enabled,
        lastRunAt: iso(lastRunAt),
        lastSuccessAt: iso(lastSuccessAt),
        // Never succeeded yet: stale only once the process itself has lived longer than the limit.
        stale: enabled && clock() - (lastSuccessAt ?? startedAt) > STALE_AFTER_MS,
      };
    },
  };
}
export type JobMonitor = ReturnType<typeof createJobMonitor>;

export interface AccessStatusJobOptions extends Partial<ScheduleOptions> {
  /** Start on `ready`. Default: everywhere except NODE_ENV=test. */
  autoStart?: boolean;
  firstDelayMs?: number;
  clock?: () => number;
  /** After a committed automatic status change of a client. */
  onChanged?: (organizationId: string) => void;
}

/** Daily at 00:05 Kyiv, plus one run a minute after the start (a restart may have skipped one). */
export function registerAccessStatusJob(
  app: FastifyInstance,
  deps: { config: Config; db: PrismaClient; options?: AccessStatusJobOptions },
): JobMonitor {
  const o = deps.options ?? {};
  const clock = o.clock ?? Date.now;
  const autoStart = o.autoStart ?? deps.config.nodeEnv !== 'test';
  const monitor = createJobMonitor(autoStart, clock);
  const loop = createLoop({
    firstDelayMs: o.firstDelayMs ?? START_DELAY_MS,
    minDelayMs: 1_000,
    onCrash: (err) => app.log.error({ err: (err as Error).name }, 'access status job crashed'),
    run: async () => {
      let result: AccessStatusResult;
      try {
        result = await runAccessStatusJob({
          db: deps.db,
          clock,
          ...(o.graceDays === undefined ? {} : { graceDays: o.graceDays }),
          ...(o.autoCloseAfterDays === undefined
            ? {}
            : { autoCloseAfterDays: o.autoCloseAfterDays }),
          ...(o.onChanged ? { onChanged: o.onChanged } : {}),
          onError: (err) =>
            app.log.error({ err: (err as Error).name }, 'access status job: a row failed'),
        });
      } catch (err) {
        monitor.record(false);
        throw err;
      }
      monitor.record(result.failed === 0);
      if (result.changed || result.failed) app.log.info(result, 'access status job');
      return result.more ? MORE_WAITING_DELAY_MS : msUntilNextRun(clock());
    },
  });
  if (autoStart) {
    app.addHook('onReady', async () => loop.start());
  }
  app.addHook('onClose', async () => loop.stop());
  return monitor;
}

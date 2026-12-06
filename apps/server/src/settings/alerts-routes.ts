import {
  alertSettingsSchema,
  alertTestBodySchema,
  type AlertTestView,
  toAlertSettings,
  type AlertSettingsView,
  type AlertStatusView,
} from '@medtablo/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { guard, tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import { AppError, validate } from '../http-errors.js';
import { ensureSettings } from './ensure.js';
import { createTestLimiter, type TestLimiter } from './test-limiter.js';

const MAX_UID_CHANGES_PER_DAY = 3;

declare module 'fastify' {
  interface FastifyInstance {
    /** Limiter of test-mode starts (a test seam: `reset()` between tests). */
    alertTestLimiter: TestLimiter;
  }
}
const DAY_MS = 86_400_000;

/** Times (epoch ms) of the last uid changes within 24 h, from the hidden `uidChanges` list. */
function recentUidChanges(stored: unknown, now: number): number[] {
  const list = (stored as { uidChanges?: unknown } | null)?.uidChanges;
  if (!Array.isArray(list)) return [];
  return list.filter((t): t is number => typeof t === 'number' && now - t < DAY_MS).slice(-10);
}

/** In-process mutex: one settings write with its cap check at a time. */
let chain: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

const view = (s: ReturnType<typeof toAlertSettings>): AlertSettingsView => ({ ...s });

/**
 * Alert settings of the organization (task 6.2): any role reads, only admin writes. Stored in
 * `Settings.alerts`; after the commit the alerts service re-reads it (recompute + notify boards).
 * The status route returns a trimmed view of the service: never the token, never upstream text.
 */
export async function registerAlertSettingsRoutes(
  app: FastifyInstance,
  db: PrismaClient,
  clientIp: (req: FastifyRequest) => string = (req) => req.ip,
): Promise<void> {
  app.get('/api/settings/alerts', { onRequest: guard() }, async (req, reply) => {
    const row = await tenantDb(req, db).settings.findFirst({ select: { alerts: true } });
    reply.header('cache-control', 'no-store');
    return view(toAlertSettings(row?.alerts));
  });

  app.put('/api/settings/alerts', { onRequest: guard('admin') }, async (req, reply) => {
    const body = validate(req).body(alertSettingsSchema.strict());
    const scoped = tenantDb(req, db);
    const orgId = req.auth!.user.organizationId;
    // Check and write are one critical section (single process, ADR 0012): two saves at the cap
    // cannot both take the last slot, and the cap query always sees the previous commit.
    const { old, changed } = await exclusive(async () => {
      const done = await scoped.$transaction(async (tx) => {
        const row = await tx.settings.findFirst({ select: { alerts: true } });
        const prev = toAlertSettings(row?.alerts);
        const diff =
          prev.oblast !== body.oblast ||
          prev.hromadaUid !== body.hromadaUid ||
          prev.partialAsYellow !== body.partialAsYellow ||
          prev.siren !== body.siren ||
          prev.showMap !== body.showMap;
        // Saving the same values changes nothing: no write, no journal row, no notification.
        if (!diff) return { old: prev, changed: false };
        const history = recentUidChanges(row?.alerts, Date.now());
        const uidChanged = body.hromadaUid !== prev.hromadaUid;
        const polled = body.oblast !== null && body.hromadaUid !== null;
        const slotNeeded = polled && (uidChanged || prev.oblast === null);
        if (uidChanged && body.hromadaUid) {
          // The request budget to alerts.in.ua is shared by every clinic: slots are scarce, so
          // an organization cannot cycle through uids to squat them (3 changes per day) ...
          if (history.length >= MAX_UID_CHANGES_PER_DAY) {
            throw new AppError(
              429,
              'hromada_rate_limit',
              'Код громади можна змінювати не більше 3 разів на добу. Спробуйте пізніше',
            );
          }
          history.push(Date.now());
        }
        // The number of distinct polled uids of the whole system is capped. Only a uid that is
        // really polled (a region is set) needs a slot, and only when it is new or just activated:
        // re-saving the same uid or toggling the siren never fails because of the cap.
        if (
          slotNeeded &&
          body.hromadaUid &&
          !(await app.alerts.canUseHromada(orgId, body.hromadaUid))
        ) {
          throw new AppError(
            409,
            'hromada_limit',
            'Досягнуто ліміт громад для опитування тривог. Залиште поле порожнім: тривога області працюватиме, або зверніться до адміністратора системи',
          );
        }
        await ensureSettings(tx);
        const { count } = await tx.settings.updateMany({
          where: {},
          // `uidChanges` is server bookkeeping: toAlertSettings ignores it, no API returns it.
          data: { alerts: { ...body, uidChanges: history } },
        });
        if (count !== 1)
          throw new AppError(409, 'write_conflict', 'Дані змінилися одночасно, повторіть дію');
        return { old: prev, changed: true };
      });
      // After the commit, also for a no-op save, and inside the same critical section: the next
      // cap check sees this organization's new config. The settings are already saved, so a
      // failing reload is logged, not an error (the next 30 s cycle re-reads every config).
      try {
        await app.alerts.reload(orgId);
      } catch (err) {
        req.log.warn({ err: (err as Error).name }, 'alerts: reload after a settings save failed');
      }
      return done;
    });
    if (changed) {
      const details: Record<string, { from: unknown; to: unknown }> = {};
      for (const key of ['oblast', 'hromadaUid', 'partialAsYellow', 'siren', 'showMap'] as const) {
        if (old[key] !== body[key]) details[key] = { from: old[key], to: body[key] };
      }
      req.audit = { entity: 'alerts-settings', details };
    } else {
      req.audit = { skip: true };
    }
    reply.header('cache-control', 'no-store');
    return view(body);
  });

  // Test mode (6.6): admin only, strict body. STARTS are limited per organization (30 s apart, 3 a
  // minute, 20 an hour) so nobody can flicker the boards; «Відбій» is never counted or blocked.
  // A test ends by itself after ALERT_TEST_MAX_MS, counted from the first start of the chain.
  const limiter = createTestLimiter();
  app.decorate('alertTestLimiter', limiter);
  app.post('/api/settings/alerts/test', { onRequest: guard('admin') }, async (req, reply) => {
    const { mode } = validate(req).body(alertTestBodySchema);
    const user = req.auth!.user;
    if (mode !== 'off') {
      const nowMs = Date.now();
      const verdict = limiter.check(user.organizationId, nowMs);
      if (!verdict.ok) {
        reply.header('retry-after', String(verdict.retryAfterSec));
        throw new AppError(
          429,
          'test_rate_limit',
          `Тест можна запускати не частіше ніж раз на 30 секунд. Спробуйте через ${verdict.retryAfterSec} с`,
        );
      }
      limiter.record(user.organizationId, nowMs);
    }
    const block = await app.alerts.setTest(user.organizationId, mode === 'off' ? null : mode, {
      actor: user.login,
      userId: user.id,
      ip: clientIp(req),
    });
    // The service journals alert_start / alert_change / alert_end with this user: no second row.
    req.audit = { skip: true };
    const status = await app.alerts.statusFor(user.organizationId);
    const out: AlertTestView = {
      level: block.level,
      source: block.source,
      testActiveUntil: status.testActiveUntil,
    };
    reply.header('cache-control', 'no-store');
    return out;
  });

  app.get('/api/settings/alerts/status', { onRequest: guard() }, async (req, reply) => {
    const s = await app.alerts.statusFor(req.auth!.user.organizationId);
    const out: AlertStatusView = {
      status: s.status,
      hasData: s.hasData,
      consecutiveErrors: s.consecutiveErrors,
      lastError: s.lastError
        ? {
            kind: s.lastError.kind,
            ...(s.lastError.httpStatus !== undefined ? { httpStatus: s.lastError.httpStatus } : {}),
            ...(s.lastError.retryAfterSec !== undefined
              ? { retryAfterSec: s.lastError.retryAfterSec }
              : {}),
            scope: s.lastError.scope,
            at: s.lastError.at,
          }
        : null,
      lastSuccessAt: s.lastSuccessAt,
      nextAttemptAt: s.nextAttemptAt,
      hromadaFresh: s.hromadaFresh,
      map: s.alert.map,
      oblast: s.alert.oblast,
      testActiveUntil: s.testActiveUntil,
      testLevel: s.testLevel,
      serverTime: new Date().toISOString(),
      level: s.alert.level,
      source: s.alert.source,
    };
    reply.header('cache-control', 'no-store');
    return out;
  });
}

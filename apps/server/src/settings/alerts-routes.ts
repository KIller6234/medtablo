import {
  alertSettingsSchema,
  alertTestBodySchema,
  type AlertTestView,
  toAlertSettings,
  type AlertSettingsView,
  type AlertStatusView,
} from '@medtablo/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { listForOblast, regionBelongsToOblast } from '../alerts/regions/regions.js';
import { guard, tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import { AppError, validate } from '../http-errors.js';
import { ensureSettings } from './ensure.js';
import { createTestLimiter, type TestLimiter } from './test-limiter.js';
import { userBranchScope } from '../switcher/active-branch.js';

declare module 'fastify' {
  interface FastifyInstance {
    /** Limiter of test-mode starts (a test seam: `reset()` between tests). */
    alertTestLimiter: TestLimiter;
  }
}

const view = (s: ReturnType<typeof toAlertSettings>): AlertSettingsView => ({ ...s });

const regionsQuery = z.object({ oblast: z.coerce.number().int().min(0).max(26) }).strict();

/**
 * Alert settings of the organization (task 6.2): any role reads, only admin writes
 * (the test mode is also open to the editor). Stored in
 * `Settings.alerts`; after the commit the alerts service re-reads it (recompute + notify boards).
 * The status route returns a trimmed view of the service: never the key, never upstream text.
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

  // Districts and communities of one oblast for the admin combobox (ADR 0015 decision 2). Static
  // data shipped with the server: no request to the provider, any authenticated role.
  app.get('/api/alerts/regions', { onRequest: guard() }, async (req, reply) => {
    const { oblast } = validate(req).query(regionsQuery);
    reply.header('cache-control', 'no-store');
    return listForOblast(oblast);
  });

  app.put('/api/settings/alerts', { onRequest: guard('admin') }, async (req, reply) => {
    const body = validate(req).body(alertSettingsSchema.strict());
    // The selection must be a District/Community of the chosen oblast. Sent together with another
    // oblast (a stale form) it is refused, never silently kept or dropped.
    if (
      body.regionId !== null &&
      (body.oblast === null || !regionBelongsToOblast(body.regionId, body.oblast))
    ) {
      throw new AppError(
        422,
        'region_invalid',
        'Район або громада не належать обраній області. Оберіть область і зі списку її район чи громаду',
      );
    }
    const scoped = tenantDb(req, db);
    const orgId = req.auth!.user.organizationId;
    const { old, changed } = await scoped.$transaction(async (tx) => {
      const row = await tx.settings.findFirst({ select: { alerts: true } });
      const prev = toAlertSettings(row?.alerts);
      const diff =
        prev.oblast !== body.oblast ||
        prev.regionId !== body.regionId ||
        prev.partialAsYellow !== body.partialAsYellow ||
        prev.siren !== body.siren ||
        prev.sirenSeconds !== body.sirenSeconds ||
        prev.showMap !== body.showMap;
      // Saving the same values changes nothing: no write, no journal row, no notification.
      if (!diff) return { old: prev, changed: false };
      await ensureSettings(tx);
      const { count } = await tx.settings.updateMany({ where: {}, data: { alerts: { ...body } } });
      if (count !== 1)
        throw new AppError(409, 'write_conflict', 'Дані змінилися одночасно, повторіть дію');
      return { old: prev, changed: true };
    });
    // After the commit, also for a no-op save (a failed earlier reload is repaired by a retry).
    // The settings are already saved, so a failing reload is logged, not an error (the next
    // polling cycle re-reads every config).
    try {
      await app.alerts.reload(orgId);
    } catch (err) {
      req.log.warn({ err: (err as Error).name }, 'alerts: reload after a settings save failed');
    }
    if (changed) {
      const details: Record<string, { from: unknown; to: unknown }> = {};
      for (const key of [
        'oblast',
        'regionId',
        'partialAsYellow',
        'siren',
        'sirenSeconds',
        'showMap',
      ] as const) {
        if (old[key] !== body[key]) details[key] = { from: old[key], to: body[key] };
      }
      req.audit = { entity: 'alerts-settings', details };
    } else {
      req.audit = { skip: true };
    }
    reply.header('cache-control', 'no-store');
    return view(body);
  });

  // Test mode (6.6): admin and editor (SPEC 6.6.3; the settings above stay admin only), strict body. STARTS are limited per organization (30 s apart, 3 a
  // minute, 20 an hour) so nobody can flicker the boards; «Відбій» is never counted or blocked.
  // A test ends by itself after ALERT_TEST_MAX_MS, counted from the first start of the chain.
  const limiter = createTestLimiter();
  app.decorate('alertTestLimiter', limiter);
  app.post(
    '/api/settings/alerts/test',
    { onRequest: guard('admin', 'editor') },
    async (req, reply) => {
      const { mode } = validate(req).body(alertTestBodySchema);
      const user = req.auth!.user;
      // A test covers every screen of the clinic. «Відбій» stays open: it can only end a test.
      if (mode !== 'off' && (await userBranchScope(req, tenantDb(req, db)))) {
        throw new AppError(
          403,
          'branch_forbidden',
          'Тест тривоги показується на всіх екранах закладу: ваш доступ обмежений філіями',
        );
      }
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
    },
  );

  app.get('/api/settings/alerts/status', { onRequest: guard() }, async (req, reply) => {
    const s = await app.alerts.statusFor(req.auth!.user.organizationId);
    const limited = (await userBranchScope(req, tenantDb(req, db))) !== null;
    const out: AlertStatusView = {
      ...(limited ? { testStartAllowed: false } : {}),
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
            at: s.lastError.at,
          }
        : null,
      lastSuccessAt: s.lastSuccessAt,
      nextAttemptAt: s.nextAttemptAt,
      effectiveIntervalSec: s.effectiveIntervalSec,
      unknownRegions: s.unknownRegions,
      ignoredTypes: s.ignoredTypes,
      snapshotAgeSec: s.snapshotAgeSec,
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

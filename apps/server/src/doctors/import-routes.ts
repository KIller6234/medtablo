import { doctorImportRequestSchema, IMPORT_LIMITS, type ImportSummary } from '@medtablo/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { guard, tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import { AppError, validate } from '../http-errors.js';
import { resolveActiveBranch } from '../switcher/active-branch.js';
import { createLimiter, type ImportRateLimit } from '../user-limiter.js';
import { isForeignKeyViolation, isTransactionConflict } from '../tx-errors.js';
import { applyPlan, planImport, summarize, toPreview } from './import-service.js';

/**
 * Maps a failed commit transaction to the API error: a Postgres serialization failure (Prisma
 * P2034: a concurrent change slipped in between planning and writing) is "stale", same as a
 * token mismatch. Anything else is rethrown as is.
 */
export function toCommitError(e: unknown): unknown {
  // A floor deleted after planning is just as stale as a changed one.
  if (isTransactionConflict(e) || isForeignKeyViolation(e)) {
    return new AppError(409, 'import_stale', 'Розклад змінився, повторіть імпорт');
  }
  return e;
}

const counters = (s: ImportSummary) => ({
  total: s.total,
  add: s.add,
  update: s.update,
  unchanged: s.unchanged,
  remove: s.remove,
});

export async function registerDoctorImportRoutes(
  app: FastifyInstance,
  db: PrismaClient,
  rateLimit: ImportRateLimit = { max: 10, windowMs: 60_000 },
): Promise<void> {
  const limit = createLimiter(rateLimit);
  // Authentication runs in `onRequest`, i.e. BEFORE the body is read: an anonymous caller gets 401
  // without the 2 MiB being parsed. The per-user limiter needs `req.auth`, so it runs after.
  const route = {
    bodyLimit: IMPORT_LIMITS.bodyBytes,
    onRequest: guard('admin', 'editor'),
    preHandler: async (req: FastifyRequest) => limit(req),
  };

  app.post('/api/doctors/import/preview', route, async (req, reply) => {
    const body = validate(req).body(doctorImportRequestSchema);
    const scoped = tenantDb(req, db);
    const active = await resolveActiveBranch(req, scoped);
    const plan = await planImport(scoped, body.rows, body.deleteMissing, active);
    const preview = toPreview(plan, body.rows.length);
    req.audit = {
      entity: 'doctor-import',
      action: 'import-preview',
      details: {
        ...counters(preview.summary),
        errors: preview.summary.errors,
        deleteMissing: body.deleteMissing,
      },
    };
    reply.header('cache-control', 'no-store');
    return preview;
  });

  app.post('/api/doctors/import', route, async (req, reply) => {
    const body = validate(req).body(doctorImportRequestSchema);
    if (!body.previewToken) {
      throw new AppError(400, 'validation_error', 'Некоректні дані запиту', [
        { in: 'body', path: 'previewToken', message: 'Потрібен токен перегляду' },
      ]);
    }
    const expected = body.previewToken;
    const scoped = tenantDb(req, db);
    const active = await resolveActiveBranch(req, scoped);
    const summary = await scoped
      .$transaction(
        async (tx) => {
          const plan = await planImport(tx, body.rows, body.deleteMissing, active);
          if (plan.token !== expected) {
            throw new AppError(409, 'import_stale', 'Розклад змінився, повторіть імпорт');
          }
          if (plan.errors.length > 0) {
            throw new AppError(
              409,
              'import_has_errors',
              'У файлі є помилки: виправте їх і повторіть',
            );
          }
          if (plan.limitExceeded) {
            throw new AppError(409, 'doctor_limit', 'Перевищено ліміт кількості лікарів закладу');
          }
          await applyPlan(tx, plan);
          return summarize(plan, body.rows.length);
        },
        { isolationLevel: 'Serializable', timeout: 30_000 },
      )
      .catch((e: unknown) => {
        throw toCommitError(e);
      });
    req.audit = {
      entity: 'doctor-import',
      action: 'import',
      details: { ...counters(summary), errors: 0, deleteMissing: body.deleteMissing },
    };
    reply.header('cache-control', 'no-store');
    return {
      add: summary.add,
      update: summary.update,
      unchanged: summary.unchanged,
      remove: summary.remove,
    };
  });
}

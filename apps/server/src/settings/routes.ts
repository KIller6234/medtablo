import {
  effectiveLangs,
  FALLBACK_LANG,
  LANGUAGE_CODE_PATTERN,
  langRotationUpdateSchema,
  toLangRotation,
  type LangRotation,
} from '@medtablo/shared';
import type { FastifyInstance } from 'fastify';
import { requireAuth, requireRole, tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import { AppError, validate } from '../http-errors.js';
import { ensureSettings } from './ensure.js';
import type { forOrganization } from '../tenant.js';

type Scoped = Pick<ReturnType<typeof forOrganization>, 'language'>;

export interface AvailableLanguage {
  code: string;
  name: string;
}

const UK_NAME = 'Українська';
/** The admin picker is bounded: more rows than this never fit a board rotation anyway. */
const MAX_LISTED = 100;

/** Enabled languages of the organization, Ukrainian first (a synthetic row when none is stored). */
export async function availableLanguages(db: Scoped): Promise<AvailableLanguage[]> {
  const rows = await db.language.findMany({
    where: { enabled: true },
    orderBy: [{ createdAt: 'asc' }, { code: 'asc' }],
    select: { code: true, name: true },
    take: MAX_LISTED,
  });
  const ok = rows.filter((l) => LANGUAGE_CODE_PATTERN.test(l.code));
  const uk = ok.find((l) => l.code === FALLBACK_LANG) ?? { code: FALLBACK_LANG, name: UK_NAME };
  return [uk, ...ok.filter((l) => l.code !== FALLBACK_LANG)];
}

const view = (rotation: LangRotation, available: AvailableLanguage[]) => ({
  langs: effectiveLangs(
    rotation.langs,
    available.map((l) => l.code),
  ),
  seconds: rotation.seconds,
  available,
});

/**
 * Which languages the board rotates and how fast: any role reads, only admin writes (SPEC 6.2).
 * Stored in `Settings.langRotation` (one row per organization, created on the first change).
 */
export async function registerSettingsRoutes(
  app: FastifyInstance,
  db: PrismaClient,
): Promise<void> {
  app.get('/api/settings/lang-rotation', { preHandler: requireAuth }, async (req, reply) => {
    const scoped = tenantDb(req, db);
    const [row, available] = await Promise.all([
      scoped.settings.findFirst({ select: { langRotation: true } }),
      availableLanguages(scoped),
    ]);
    reply.header('cache-control', 'no-store');
    return view(toLangRotation(row?.langRotation), available);
  });

  app.put(
    '/api/settings/lang-rotation',
    { preHandler: requireRole('admin') },
    async (req, reply) => {
      const body = validate(req).body(langRotationUpdateSchema);
      // Read, check and write in one transaction: the journal compares with what was overwritten.
      // Read, check and write in one transaction: the journal compares with what was overwritten.
      // A listed language that is switched off (`enabled=false`) is switched on here, in the same
      // transaction (task 4.3b): "shown on the board" is one admin action, never a half-done state.
      const { old, changed, enabled, available } = await tenantDb(req, db).$transaction(
        async (tx) => {
          const stored = await tx.language.findMany({
            where: { code: { in: body.langs } },
            select: { code: true, enabled: true },
          });
          const byCode = new Map(stored.map((l) => [l.code, l]));
          const refused = body.langs.filter(
            (c) => c !== FALLBACK_LANG && (!byCode.has(c) || !LANGUAGE_CODE_PATTERN.test(c)),
          );
          if (refused.length > 0) {
            throw new AppError(
              400,
              'language_unavailable',
              'Мова не знайдена',
              refused.map((code) => ({ code })),
            );
          }
          const enabled = body.langs.filter((c) => byCode.get(c)?.enabled === false);
          if (enabled.length > 0) {
            await tx.language.updateMany({
              where: { code: { in: enabled }, enabled: false },
              data: { enabled: true },
            });
          }
          const row = await tx.settings.findFirst({ select: { langRotation: true } });
          const prev = toLangRotation(row?.langRotation);
          const diff =
            prev.seconds !== body.seconds ||
            prev.langs.length !== body.langs.length ||
            prev.langs.some((c, i) => c !== body.langs[i]);
          // Saving the same values changes nothing: no write, no updatedAt bump, no journal row.
          if (diff) {
            await ensureSettings(tx);
            const { count } = await tx.settings.updateMany({
              where: {},
              data: { langRotation: body },
            });
            // A write that touched no row must not be answered or journaled as done.
            if (count !== 1)
              throw new Error('lang-rotation: Settings row missing after ensureSettings');
          }
          const available = await availableLanguages(tx);
          return { old: prev, changed: diff || enabled.length > 0, enabled, available };
        },
      );
      req.audit = changed
        ? {
            entity: 'lang-rotation',
            details: {
              langs: { from: old.langs, to: body.langs },
              seconds: { from: old.seconds, to: body.seconds },
              ...(enabled.length > 0 ? { enabled } : {}),
            },
          }
        : { skip: true };
      reply.header('cache-control', 'no-store');
      return view(body, available);
    },
  );
}

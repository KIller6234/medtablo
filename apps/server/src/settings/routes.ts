import {
  effectiveLangs,
  FALLBACK_LANG,
  LANGUAGE_CODE_PATTERN,
  langRotationUpdateSchema,
  toLangRotation,
  type BoardView,
  type LangRotation,
} from '@medtablo/shared';
import type { FastifyInstance } from 'fastify';
import { guard, tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import { AppError, validate } from '../http-errors.js';
import { withConflictRetry } from '../tx-errors.js';
import { ensureSettings } from './ensure.js';
import { boardViewOf, setBoardView } from './board-view.js';
import { nightReloadOf, setNightReload } from './night-reload.js';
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

const view = (
  rotation: LangRotation,
  available: AvailableLanguage[],
  nightReload: boolean,
  boardView: BoardView | null,
) => ({
  nightReload,
  boardView,
  langs: effectiveLangs(
    rotation.langs,
    available.map((l) => l.code),
  ),
  seconds: rotation.seconds,
  available,
});

export interface SettingsRoutesOptions {
  /**
   * Test seam: runs inside the transaction after the languages were read and before they are
   * written (deterministic interleaving); `attempt` starts at 1 and grows with every retry.
   */
  afterRead?: (attempt: number) => Promise<void>;
  /** Test only: lets a test switch SERIALIZABLE off to pin the row-count check on its own. */
  isolationLevel?: 'Serializable' | 'ReadCommitted';
}

/** Same level as languages/service.ts: the enable and the rotation write see one consistent set. */
/** One attempt is short (a few small queries): 8 s, not 30 s, so a stuck attempt frees its connection. */
const TX_TIMEOUT_MS = 8_000;

/**
 * Which languages the board rotates and how fast: any role reads, only admin writes (SPEC 6.2).
 * Stored in `Settings.langRotation` (one row per organization, created on the first change).
 */
export async function registerSettingsRoutes(
  app: FastifyInstance,
  db: PrismaClient,
  options: SettingsRoutesOptions = {},
): Promise<void> {
  app.get('/api/settings/lang-rotation', { onRequest: guard() }, async (req, reply) => {
    const scoped = tenantDb(req, db);
    const [row, available] = await Promise.all([
      scoped.settings.findFirst({ select: { langRotation: true } }),
      availableLanguages(scoped),
    ]);
    reply.header('cache-control', 'no-store');
    return view(
      toLangRotation(row?.langRotation),
      available,
      nightReloadOf(row?.langRotation),
      boardViewOf(row?.langRotation),
    );
  });

  app.put('/api/settings/lang-rotation', { onRequest: guard('admin') }, async (req, reply) => {
    const body = validate(req).body(langRotationUpdateSchema);
    // The nightly reload switch (R1.8b) has its own body; the rotation stays untouched.
    if ('nightReload' in body) {
      const { prev, changed } = await setNightReload(req, db, body.nightReload);
      req.audit = changed
        ? { entity: 'night-reload', details: { nightReload: { from: prev, to: body.nightReload } } }
        : { skip: true };
      const scoped = tenantDb(req, db);
      const [row, available] = await Promise.all([
        scoped.settings.findFirst({ select: { langRotation: true } }),
        availableLanguages(scoped),
      ]);
      reply.header('cache-control', 'no-store');
      return view(
        toLangRotation(row?.langRotation),
        available,
        body.nightReload,
        boardViewOf(row?.langRotation),
      );
    }
    // Rows per page and flip period (R1.7): own body, the rotation stays untouched.
    if ('boardView' in body) {
      const { prev, changed } = await setBoardView(req, db, body.boardView);
      req.audit = changed
        ? {
            entity: 'board-view',
            details: {
              rowsPerPage: {
                from: prev?.rowsPerPage ?? null,
                to: body.boardView?.rowsPerPage ?? null,
              },
              pageSeconds: {
                from: prev?.pageSeconds ?? null,
                to: body.boardView?.pageSeconds ?? null,
              },
            },
          }
        : { skip: true };
      const scoped = tenantDb(req, db);
      const [row, available] = await Promise.all([
        scoped.settings.findFirst({ select: { langRotation: true } }),
        availableLanguages(scoped),
      ]);
      reply.header('cache-control', 'no-store');
      return view(
        toLangRotation(row?.langRotation),
        available,
        nightReloadOf(row?.langRotation),
        body.boardView,
      );
    }
    // Read, check and write in one transaction: the journal compares with what was overwritten.
    // A listed language that is switched off (`enabled=false`) is switched on here, in the same
    // transaction (task 4.3b): "shown on the board" is one admin action, never a half-done state.
    const attempt = (n: number) =>
      tenantDb(req, db).$transaction(
        async (tx) => {
          const stored = await tx.language.findMany({
            where: { code: { in: body.langs } },
            select: { code: true, enabled: true },
          });
          await options.afterRead?.(n);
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
            const { count } = await tx.language.updateMany({
              where: { code: { in: enabled }, enabled: false },
              data: { enabled: true },
            });
            // Defence in depth: under SERIALIZABLE a concurrent DELETE aborts the transaction (40001,
            // retried) before this point. If the isolation is ever weakened, a short count still
            // refuses to journal a change that did not happen (one conflict code: write_conflict).
            if (count !== enabled.length) {
              throw new AppError(409, 'write_conflict', 'Дані змінилися одночасно, повторіть дію');
            }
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
            // The same column also holds the ticker (task D1): keep every key that is not ours.
            const kept: Record<string, unknown> =
              row?.langRotation &&
              typeof row.langRotation === 'object' &&
              !Array.isArray(row.langRotation)
                ? { ...(row.langRotation as Record<string, unknown>) }
                : {};
            delete kept.langs;
            delete kept.seconds;
            const { count } = await tx.settings.updateMany({
              where: {},
              data: { langRotation: { ...kept, ...body } },
            });
            // A write that touched no row must not be answered or journaled as done.
            if (count !== 1)
              throw new AppError(409, 'write_conflict', 'Дані змінилися одночасно, повторіть дію');
          }
          const available = await availableLanguages(tx);
          return {
            old: prev,
            changed: diff || enabled.length > 0,
            enabled,
            available,
            night: nightReloadOf(row?.langRotation),
            boardView: boardViewOf(row?.langRotation),
          };
        },
        { isolationLevel: options.isolationLevel ?? 'Serializable', timeout: TX_TIMEOUT_MS },
      );
    const { old, changed, enabled, available, night, boardView } = await withConflictRetry(attempt);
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
    return view(body, available, night, boardView);
  });
}

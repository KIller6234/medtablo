import { sameIds, tickerUpdateSchema, toTicker, type Ticker } from '@medtablo/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { guard, tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import { AppError, validate } from '../http-errors.js';
import { userBranchScope, visibleBranchScope } from '../switcher/active-branch.js';
import { withConflictRetry } from '../tx-errors.js';
import { createLimiter, type ImportRateLimit } from '../user-limiter.js';
import { asObject } from './as-object.js';
import { ensureSettings } from './ensure.js';

const TX_TIMEOUT_MS = 8_000;

/**
 * Floors the caller does not see (branches outside the access or the account). Their zones are not
 * sent to it and survive its saves.
 */
async function hiddenFloors(
  req: FastifyRequest,
  scoped: ReturnType<typeof tenantDb>,
): Promise<ReadonlySet<string>> {
  const scope = await visibleBranchScope(req, scoped);
  if (!scope) return new Set();
  const [all, own] = await Promise.all([
    scoped.floor.findMany({ select: { id: true } }),
    scoped.floor.findMany({ where: scope.rows, select: { id: true } }),
  ]);
  const seen = new Set(own.map((f) => f.id));
  return new Set(all.map((f) => f.id).filter((id) => !seen.has(id)));
}

const same = (a: Ticker, b: Ticker): boolean =>
  a.enabled === b.enabled &&
  a.speed === b.speed &&
  a.from === b.from &&
  a.to === b.to &&
  sameIds(a.floorIds, b.floorIds) &&
  JSON.stringify(Object.entries(a.texts).sort()) === JSON.stringify(Object.entries(b.texts).sort());

/** The journal gets what changed and the text LENGTHS, never the text itself. */
function auditDetails(prev: Ticker, next: Ticker): Record<string, unknown> {
  const details: Record<string, unknown> = {};
  if (prev.enabled !== next.enabled) details.enabled = { from: prev.enabled, to: next.enabled };
  if (prev.speed !== next.speed) details.speed = { from: prev.speed, to: next.speed };
  if (prev.from !== next.from) details.from = { from: prev.from, to: next.from };
  if (prev.to !== next.to) details.to = { from: prev.to, to: next.to };
  if (!sameIds(prev.floorIds, next.floorIds))
    details.floors = { from: prev.floorIds.length, to: next.floorIds.length };
  const texts: Record<string, { from: number; to: number }> = {};
  for (const code of new Set([...Object.keys(prev.texts), ...Object.keys(next.texts)])) {
    const from = prev.texts[code]?.length ?? 0;
    const to = next.texts[code]?.length ?? 0;
    if (prev.texts[code] !== next.texts[code]) texts[code] = { from, to };
  }
  if (Object.keys(texts).length > 0) details.texts = texts;
  return details;
}

/**
 * Moving line at the bottom of the board (task D1): any role reads, admin and editor write (the owner
 * as admin), a viewer only reads. It lives in `Settings.langRotation.ticker` (no schema change; the rotation save
 * keeps this key). The text is plain text: the board never renders it as HTML.
 */
export interface TickerRoutesOptions {
  /** Writes per user and per address in a window (default 10 a minute). */
  rateLimit?: ImportRateLimit;
  /** Bucket key of the caller's address; 401 and 403 count, so it runs before the guard. */
  clientIp?: (req: FastifyRequest) => string;
}

export async function registerTickerSettingsRoutes(
  app: FastifyInstance,
  db: PrismaClient,
  options: TickerRoutesOptions = {},
): Promise<void> {
  const window = options.rateLimit ?? { max: 10, windowMs: 60_000 };
  const byUser = createLimiter(window);
  const ipHits = new Map<string, { count: number; resetAt: number }>();
  const byIp = (req: FastifyRequest) => {
    const now = Date.now();
    for (const [k, v] of ipHits) if (v.resetAt <= now) ipHits.delete(k);
    const key = (options.clientIp ?? ((r) => r.ip))(req);
    const cur = ipHits.get(key) ?? { count: 0, resetAt: now + window.windowMs };
    cur.count++;
    ipHits.set(key, cur);
    if (cur.count > window.max)
      throw new AppError(429, 'too_many_requests', 'Забагато запитів, спробуйте пізніше');
  };
  app.get('/api/settings/ticker', { onRequest: guard() }, async (req, reply) => {
    const scoped = tenantDb(req, db);
    const row = await scoped.settings.findFirst({ select: { langRotation: true } });
    reply.header('cache-control', 'no-store');
    const ticker = toTicker(asObject(row?.langRotation).ticker);
    const limited = (await userBranchScope(req, scoped)) !== null;
    const hidden = await hiddenFloors(req, scoped);
    const floorIds = ticker.floorIds.filter((id) => !hidden.has(id));
    const otherZones = floorIds.length < ticker.floorIds.length;
    return {
      ...ticker,
      floorIds,
      ...(limited ? { readOnly: true } : {}),
      ...(otherZones ? { otherZones: true } : {}),
    };
  });

  const write = {
    onRequest: [
      async (req: FastifyRequest) => byIp(req),
      guard('admin', 'editor'),
      async (req: FastifyRequest) => byUser(req),
    ],
  };
  app.put('/api/settings/ticker', write, async (req, reply) => {
    const { allScreens = false, ...body } = validate(req).body(tickerUpdateSchema);
    // The line is shared by the screens of every branch.
    if (await userBranchScope(req, tenantDb(req, db))) {
      throw new AppError(
        403,
        'branch_forbidden',
        'Рядок спільний для всього закладу: ваш доступ обмежений філіями',
      );
    }
    // Zones are floors of THIS client: a foreign or unknown id is refused, never stored.
    if (body.floorIds.length > 0) {
      const found = await tenantDb(req, db).floor.count({ where: { id: { in: body.floorIds } } });
      if (found !== body.floorIds.length)
        throw new AppError(422, 'unknown_floor', 'Невідомий поверх у списку зон');
    }
    // An explicit "every screen" drops the zones the caller does not see; anything else keeps them.
    const hidden =
      allScreens && body.floorIds.length === 0
        ? new Set<string>()
        : await hiddenFloors(req, tenantDb(req, db));
    const attempt = () =>
      tenantDb(req, db).$transaction(
        async (tx) => {
          const row = await tx.settings.findFirst({ select: { langRotation: true } });
          const stored = asObject(row?.langRotation);
          const prev = toTicker(stored.ticker);
          const kept = prev.floorIds.filter((id) => hidden.has(id));
          const next = { ...body, floorIds: [...new Set([...body.floorIds, ...kept])] };
          if (row && same(prev, next)) return { prev, next, changed: false };
          await ensureSettings(tx);
          const fresh = await tx.settings.findFirst({ select: { langRotation: true } });
          const { count } = await tx.settings.updateMany({
            where: {},
            data: { langRotation: { ...asObject(fresh?.langRotation), ticker: next } },
          });
          if (count !== 1)
            throw new AppError(409, 'write_conflict', 'Дані змінилися одночасно, повторіть дію');
          return { prev, next, changed: true };
        },
        { isolationLevel: 'Serializable', timeout: TX_TIMEOUT_MS },
      );
    const { prev, next, changed } = await withConflictRetry(attempt);
    const details = changed ? auditDetails(prev, next) : {};
    req.audit = Object.keys(details).length > 0 ? { entity: 'ticker', details } : { skip: true };
    reply.header('cache-control', 'no-store');
    return body;
  });
}

import { z } from 'zod';
import { FALLBACK_LANG } from '../i18n/catalog.js';
import { LANGUAGE_CODE_PATTERN, MAX_LANGUAGE_CODE, MAX_PLAYER_LANGUAGES } from '../i18n/limits.js';
import { kyivWallToInstant } from './ticker-time.js';
import { nfc, UNSAFE_TEXT_ERROR, UNSAFE_TEXT_RE } from './text.js';

/** Plain text only (never HTML): one line, at most this many characters per language. */
export const TICKER_LIMITS = {
  text: 300,
  /** Floors one ticker may name (a client has far fewer). */
  floors: 200,
  /** The longest period of one ticker, in days. */
  periodDays: 366,
} as const;

/** Scroll speed steps; the player turns a step into pixels per second (board-width based). */
export const TICKER_SPEEDS = ['slow', 'normal', 'fast'] as const;
export type TickerSpeed = (typeof TICKER_SPEEDS)[number];
export const tickerSpeedSchema = z.enum(TICKER_SPEEDS);

const codeSchema = z.string().max(MAX_LANGUAGE_CODE).regex(LANGUAGE_CODE_PATTERN);

const textSchema = nfc(
  z
    .string()
    .trim()
    .max(TICKER_LIMITS.text, `Не більше ${TICKER_LIMITS.text} символів`)
    .refine((v) => !UNSAFE_TEXT_RE.test(v), { message: UNSAFE_TEXT_ERROR }),
);

const textsSchema = z
  .record(codeSchema, textSchema)
  .refine((o) => Object.keys(o).length <= MAX_PLAYER_LANGUAGES, { message: 'too many languages' })
  .transform((o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== '')));

const wallSchema = z
  .string()
  .refine((v) => kyivWallToInstant(v) !== null, { message: 'Невірна дата або час' })
  .nullable();

const floorIdsSchema = z
  .array(z.string().min(1).max(64))
  .max(TICKER_LIMITS.floors)
  .transform((a) => [...new Set(a)]);

/**
 * Moving line at the bottom of the board (task D1): text per language, Ukrainian is the fallback.
 * `floorIds` = the zones (floors) that show it, empty = every screen. `from`/`to` = the period in
 * Kyiv time ("YYYY-MM-DDTHH:mm", to the minute), both optional; `to` is the first minute it is gone.
 */
export const tickerSchema = z.object({
  enabled: z.boolean(),
  speed: tickerSpeedSchema,
  texts: textsSchema,
  floorIds: floorIdsSchema.default([]),
  from: wallSchema.default(null),
  to: wallSchema.default(null),
});
export type Ticker = z.infer<typeof tickerSchema>;

/**
 * GET answer. `otherZones`: there are zones on floors the caller does not see (their ids are not
 * sent; a save keeps them). `readOnly`: a limited account (КК-6) may only view.
 */
export const tickerViewSchema = tickerSchema.extend({
  readOnly: z.boolean().optional(),
  otherZones: z.boolean().optional(),
});
export type TickerView = z.infer<typeof tickerViewSchema>;

/** Same set of floor ids, whatever the order. */
export const sameIds = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');

/**
 * Drops floor ids that no longer exist (a floor was deleted). `lost` = zones were chosen and not one
 * of them exists any more: the line is then NOT widened to every screen, it is shown nowhere until an
 * admin picks zones again (the safe reading of "only these floors").
 */
export function pruneZones(
  ticker: Ticker,
  existing: ReadonlySet<string>,
): { ticker: Ticker; lost: boolean } {
  const floorIds = ticker.floorIds.filter((id) => existing.has(id));
  return {
    ticker: { ...ticker, floorIds },
    lost: ticker.floorIds.length > 0 && floorIds.length === 0,
  };
}

/** PUT body: the whole value, nothing else. The period must be a real, forward, bounded range. */
export const tickerWriteSchema = tickerSchema.extend({
  /** "Every screen" chosen explicitly: also drops the zones the caller does not see. */
  allScreens: z.boolean().optional(),
});

export const tickerUpdateSchema = tickerWriteSchema.strict().superRefine((v, ctx) => {
  const from = v.from === null ? null : kyivWallToInstant(v.from);
  const to = v.to === null ? null : kyivWallToInstant(v.to);
  if (from !== null && to !== null) {
    if (to <= from) {
      ctx.addIssue({ code: 'custom', path: ['to'], message: 'Кінець має бути пізніше початку' });
    } else if (to - from > TICKER_LIMITS.periodDays * 86_400_000) {
      ctx.addIssue({
        code: 'custom',
        path: ['to'],
        message: `Період не довший за ${TICKER_LIMITS.periodDays} діб`,
      });
    }
  }
});
export type TickerUpdate = z.input<typeof tickerUpdateSchema>;

export const DEFAULT_TICKER: Ticker = {
  enabled: false,
  speed: 'normal',
  texts: {},
  floorIds: [],
  from: null,
  to: null,
};

/** A stored value may be anything: bad parts fall back to the default, good ones are kept. */
export function toTicker(stored: unknown): Ticker {
  const o = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>;
  const raw = o.texts && typeof o.texts === 'object' && !Array.isArray(o.texts) ? o.texts : {};
  const texts: Record<string, string> = {};
  for (const [code, v] of Object.entries(raw)) {
    if (!codeSchema.safeParse(code).success) continue;
    const p = textSchema.safeParse(v);
    if (p.success && p.data !== '' && Object.keys(texts).length < MAX_PLAYER_LANGUAGES)
      texts[code] = p.data;
  }
  const speed = tickerSpeedSchema.safeParse(o.speed);
  const floors = floorIdsSchema.safeParse(o.floorIds);
  const wall = (v: unknown) => {
    const p = wallSchema.safeParse(v);
    return p.success ? p.data : null;
  };
  return {
    enabled: o.enabled === true,
    speed: speed.success ? speed.data : DEFAULT_TICKER.speed,
    texts,
    floorIds: floors.success ? floors.data : [],
    from: wall(o.from),
    to: wall(o.to),
  };
}

/** What the board gets: no `enabled` flag (a disabled or empty ticker is simply absent). */
export const playerTickerSchema = z.object({
  speed: tickerSpeedSchema,
  texts: z
    .record(z.string().max(MAX_LANGUAGE_CODE), z.string().max(TICKER_LIMITS.text * 2))
    .refine((o) => Object.keys(o).length > 0 && Object.keys(o).length <= MAX_PLAYER_LANGUAGES),
  /** Period as ISO instants; the board checks them against the (server-corrected) clock. */
  from: z.string().datetime().optional().catch(undefined),
  to: z.string().datetime().optional().catch(undefined),
});
export type PlayerTicker = z.infer<typeof playerTickerSchema>;

export interface TickerScope {
  /** The screen's floor, null = a screen of all floors. */
  floorId: string | null;
}

/**
 * The ticker block of the player state: only Ukrainian and the rotation languages travel. With a
 * `scope`: a floor screen gets the ticker only for "all floors" or its own floor, an all-floors
 * screen gets any ticker that names at least one floor. The state body is cached per version and
 * never depends on the clock, so the period is sent as it is (even an ended or a future one): the
 * board decides by its own, server-corrected clock, with no new state needed at the boundary.
 */
export function playerTicker(
  t: Ticker,
  rotation: readonly string[],
  scope?: TickerScope,
): PlayerTicker | undefined {
  if (!t.enabled) return undefined;
  if (scope) {
    if (scope.floorId !== null && t.floorIds.length > 0 && !t.floorIds.includes(scope.floorId))
      return undefined;
  }
  const keep = new Set([FALLBACK_LANG, ...rotation]);
  const texts = Object.fromEntries(Object.entries(t.texts).filter(([c]) => keep.has(c)));
  if (Object.keys(texts).length === 0) return undefined;
  const from = t.from === null ? null : kyivWallToInstant(t.from);
  const to = t.to === null ? null : kyivWallToInstant(t.to);
  return {
    speed: t.speed,
    texts,
    ...(from !== null ? { from: new Date(from).toISOString() } : {}),
    ...(to !== null ? { to: new Date(to).toISOString() } : {}),
  };
}

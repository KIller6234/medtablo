// Air-raid alert levels (docs/ALERTS.md, CLAUDE.md "Повітряні тривоги"). Pure functions only: the
// server poller and the admin preview share them, nothing here touches the network or the clock.
import { z } from 'zod';

/** alerts.in.ua v2 status characters: red, yellow, partial (some raions/hromadas), none. */
export const ALERT_STATUS_CHARS = ['R', 'Y', 'P', 'N'] as const;
export type AlertStatusChar = (typeof ALERT_STATUS_CHARS)[number];
export const alertStatusCharSchema = z.enum(ALERT_STATUS_CHARS);

export const ALERT_LEVELS = ['none', 'yellow', 'red'] as const;
export type AlertLevel = (typeof ALERT_LEVELS)[number];
export type TestLevel = Exclude<AlertLevel, 'none'>;

/** The by-oblast endpoint returns one character per oblast, in the order of `ALERT_OBLASTS`. */
export const OBLAST_COUNT = 27;
const OBLAST_STRING = /^[RYPN]{27}$/;

/** A hromada/raion/oblast uid becomes a URL path segment: digits only, never anything else. */
export const ALERT_UID_PATTERN = /^[0-9]{1,8}$/;

/** Strips leading zeros; '' when nothing is left ('0', '000': not a uid). Input must match the pattern. */
export function normalizeAlertUid(uid: string): string {
  return uid.replace(/^0+/, '');
}

/** Index 0-26 = position in the by-oblast string (docs/ALERTS.md). */
export const ALERT_OBLASTS = [
  'АР Крим',
  'Волинська',
  'Вінницька',
  'Дніпропетровська',
  'Донецька',
  'Житомирська',
  'Закарпатська',
  'Запорізька',
  'Івано-Франківська',
  'м. Київ',
  'Київська',
  'Кіровоградська',
  'Луганська',
  'Львівська',
  'Миколаївська',
  'Одеська',
  'Полтавська',
  'Рівненська',
  'м. Севастополь',
  'Сумська',
  'Тернопільська',
  'Харківська',
  'Херсонська',
  'Хмельницька',
  'Черкаська',
  'Чернівецька',
  'Чернігівська',
] as const;

/** The 27-character string, or null when anything is off (a bad answer is "no data", never a guess). */
export function parseOblastStatuses(v: unknown): string | null {
  return typeof v === 'string' && OBLAST_STRING.test(v) ? v : null;
}

/** One character R/Y/P/N, or null. */
export function parseRegionStatus(v: unknown): AlertStatusChar | null {
  const r = alertStatusCharSchema.safeParse(v);
  return r.success ? r.data : null;
}

export interface ComputeLevelInput {
  /** Status of the organization's oblast; null/undefined = unknown. */
  oblast?: AlertStatusChar | null | undefined;
  /** Configured hromada uid ('' / null = none). */
  hromadaUid?: string | null | undefined;
  /** Status of that hromada; null/undefined = unknown (not fetched yet, or the request failed). */
  hromada?: AlertStatusChar | null | undefined;
  partialAsYellow: boolean;
  /** Admin test mode: shown only when it is MORE severe than the real level (never lowers one). */
  test?: TestLevel | null | undefined;
}

/**
 * The level a board shows.
 *  - the admin test mode wins only when it is more severe than the real level: a test never
 *    lowers a real alert, and at equal severity the real alert is the one shown (no "ТЕСТ" mark);
 *  - with a configured hromada whose status is KNOWN, the hromada decides in both directions
 *    (oblast R + hromada N = none, oblast N + hromada R = red); when the hromada status is unknown
 *    the oblast decides (better one alarm too many than one missed);
 *  - R -> red, Y -> yellow, N -> none;
 *  - P (partial) -> yellow only when `partialAsYellow`, else none. A hromada uid may be a raion
 *    that answers P: the same rule applies.
 */
export function computeLevel(i: ComputeLevelInput): AlertLevel {
  const real = realLevel(i);
  return i.test && testOutranks(i.test, real) ? i.test : real;
}

const RANK: Record<AlertLevel, number> = { none: 0, yellow: 1, red: 2 };

/** True when a test of this level is shown over the real level (strictly more severe). */
export function testOutranks(test: TestLevel, real: AlertLevel): boolean {
  return RANK[test] > RANK[real];
}

function realLevel(i: ComputeLevelInput): AlertLevel {
  const useHromada = Boolean(i.hromadaUid) && i.hromada != null;
  const status = useHromada ? i.hromada : i.oblast;
  switch (status) {
    case 'R':
      return 'red';
    case 'Y':
      return 'yellow';
    case 'P':
      return i.partialAsYellow ? 'yellow' : 'none';
    default:
      return 'none';
  }
}

/** `Settings.alerts` (CLAUDE.md): which region a clinic watches and how the board reacts. */
export interface AlertSettings {
  /** Oblast index 0-26; null = not configured (no alerts for this organization). */
  oblast: number | null;
  /** Optional hromada (or raion) uid; null = none. */
  hromadaUid: string | null;
  partialAsYellow: boolean;
  siren: boolean;
  /** Show the alert map on the board (6.3). */
  showMap: boolean;
}

export const DEFAULT_ALERT_SETTINGS: AlertSettings = {
  oblast: null,
  hromadaUid: null,
  partialAsYellow: true,
  siren: true,
  showMap: true,
};

/** Write schema of the settings (6.2): strict, `''` for hromadaUid is "none". */
export const alertSettingsSchema = z.object({
  oblast: z
    .number()
    .int()
    .min(0)
    .max(OBLAST_COUNT - 1)
    .nullable(),
  hromadaUid: z
    .union([z.literal(''), z.string().regex(ALERT_UID_PATTERN)])
    .nullable()
    // '1', '01' and '001' are the same uid: one canonical form (the slot cap counts it once).
    .transform((v) => (v ? normalizeAlertUid(v) : null))
    .refine((v) => v === null || v !== '', { message: 'invalid uid' }),
  partialAsYellow: z.boolean(),
  siren: z.boolean(),
  /** Omitted (an older client) = on. */
  showMap: z.boolean().default(true),
});

/** A stored value may be anything (older data, manual edit): bad fields fall back one by one. */
export function toAlertSettings(stored: unknown): AlertSettings {
  const o = (
    stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {}
  ) as Record<string, unknown>;
  const d = DEFAULT_ALERT_SETTINGS;
  const oblast = alertSettingsSchema.shape.oblast.safeParse(o.oblast);
  const uid = alertSettingsSchema.shape.hromadaUid.safeParse(o.hromadaUid);
  return {
    oblast: oblast.success ? oblast.data : d.oblast,
    hromadaUid: uid.success ? uid.data : d.hromadaUid,
    partialAsYellow: typeof o.partialAsYellow === 'boolean' ? o.partialAsYellow : d.partialAsYellow,
    siren: typeof o.siren === 'boolean' ? o.siren : d.siren,
    showMap: typeof o.showMap === 'boolean' ? o.showMap : d.showMap,
  };
}

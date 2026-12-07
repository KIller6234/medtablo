// Air-raid alert levels (docs/ALERTS.md, CLAUDE.md "Повітряні тривоги"). Pure functions only: the
// server poller and the admin preview share them, nothing here touches the network or the clock.
import { z } from 'zod';

/** Region status characters (ADR 0015): red, yellow, partial (some districts/communities), none. */
export const ALERT_STATUS_CHARS = ['R', 'Y', 'P', 'N'] as const;
export type AlertStatusChar = (typeof ALERT_STATUS_CHARS)[number];
export const alertStatusCharSchema = z.enum(ALERT_STATUS_CHARS);

export const ALERT_LEVELS = ['none', 'yellow', 'red'] as const;
export type AlertLevel = (typeof ALERT_LEVELS)[number];
export type TestLevel = Exclude<AlertLevel, 'none'>;

/** The map string has one character per oblast slot, in the order of `ALERT_OBLASTS`. */
export const OBLAST_COUNT = 27;
/** `U` = the provider has no usable data for that slot (Crimea, Sevastopol). */
export const OBLAST_STRING = /^[RYPNU]{27}$/;

/** A provider region id (District or Community): digits only. Never part of any URL. */
export const ALERT_REGION_ID_PATTERN = /^[0-9]{1,6}$/;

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

/**
 * Slot index -> Ukraine Alarm region id of the oblast (ADR 0015 section 2). Slot 18 (Sevastopol) is
 * absent from the provider. Slot 0 (Crimea, 9999) has an id but its alerts are excluded by rule
 * (a permanent stale 2022 alert). A test in the server checks every name against the regions list.
 */
export const ALERT_OBLAST_REGION_IDS: readonly (string | null)[] = [
  '9999', // 0 АР Крим
  '8', // 1 Волинська
  '4', // 2 Вінницька
  '9', // 3 Дніпропетровська
  '28', // 4 Донецька
  '10', // 5 Житомирська
  '11', // 6 Закарпатська
  '12', // 7 Запорізька
  '13', // 8 Івано-Франківська
  '31', // 9 м. Київ
  '14', // 10 Київська
  '15', // 11 Кіровоградська
  '16', // 12 Луганська
  '27', // 13 Львівська
  '17', // 14 Миколаївська
  '18', // 15 Одеська
  '19', // 16 Полтавська
  '5', // 17 Рівненська
  null, // 18 м. Севастополь
  '20', // 19 Сумська
  '21', // 20 Тернопільська
  '22', // 21 Харківська
  '23', // 22 Херсонська
  '3', // 23 Хмельницька
  '24', // 24 Черкаська
  '26', // 25 Чернівецька
  '25', // 26 Чернігівська
];

/** Slots that never show a real alert (no data from the provider, or excluded by rule). */
export const ALERT_NO_DATA_SLOTS: readonly number[] = [0, 18];

/** One character R/Y/P/N, or null. */
export function parseRegionStatus(v: unknown): AlertStatusChar | null {
  const r = alertStatusCharSchema.safeParse(v);
  return r.success ? r.data : null;
}

export interface ComputeLevelInput {
  /** Status of the organization's oblast; null/undefined = unknown. */
  oblast?: AlertStatusChar | null | undefined;
  /** Selected District/Community provider id (null/'' = none). */
  regionId?: string | null | undefined;
  /** Status of that region; null/undefined = unknown (no trusted snapshot). */
  region?: AlertStatusChar | null | undefined;
  partialAsYellow: boolean;
  /** Admin test mode: shown only when it is MORE severe than the real level (never lowers one). */
  test?: TestLevel | null | undefined;
}

/**
 * The level a board shows.
 *  - the admin test mode wins only when it is more severe than the real level: a test never
 *    lowers a real alert, and at equal severity the real alert is the one shown (no "ТЕСТ" mark);
 *  - with a selected district/community whose status is KNOWN, it decides in both directions (its
 *    status already includes the alerts inherited from its district and oblast, so a state-wide red
 *    still gives red); when that status is unknown the oblast decides (better one alarm too many
 *    than one missed);
 *  - R -> red, Y -> yellow, N -> none;
 *  - P (partial) -> yellow only when `partialAsYellow`, else none (also for a selected district
 *    that has alerts only in its communities).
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
  const useRegion = Boolean(i.regionId) && i.region != null;
  const status = useRegion ? i.region : i.oblast;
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

/** How long the board siren sounds, seconds (customer decision, task A.3): 10-60, default 30. */
export const SIREN_SECONDS = { min: 10, max: 60, default: 30 } as const;

/** `Settings.alerts` (CLAUDE.md): which region a clinic watches and how the board reacts. */
export interface AlertSettings {
  /** Oblast index 0-26; null = not configured (no alerts for this organization). */
  oblast: number | null;
  /** Optional District/Community provider id (validated against the region list); null = whole oblast. */
  regionId: string | null;
  partialAsYellow: boolean;
  siren: boolean;
  /** Length of one siren sound in seconds (10-60, default 30); it repeats every 60 s while the alert lasts. */
  sirenSeconds: number;
  /** Show the alert map on the board (6.3). */
  showMap: boolean;
}

export const DEFAULT_ALERT_SETTINGS: AlertSettings = {
  oblast: null,
  regionId: null,
  partialAsYellow: true,
  siren: true,
  sirenSeconds: SIREN_SECONDS.default,
  showMap: true,
};

/** Write schema of the settings (6.2): `''` for regionId is "none". Membership is checked by the server. */
export const alertSettingsSchema = z.object({
  oblast: z
    .number()
    .int()
    .min(0)
    .max(OBLAST_COUNT - 1)
    .nullable(),
  regionId: z
    .union([z.literal(''), z.string().regex(ALERT_REGION_ID_PATTERN)])
    .nullable()
    .transform((v) => (v ? v : null))
    // Omitted (an older client, a short script) = none.
    .default(null),
  partialAsYellow: z.boolean(),
  siren: z.boolean(),
  /** Omitted (an older client) = 30 s. */
  sirenSeconds: z
    .number()
    .int()
    .min(SIREN_SECONDS.min)
    .max(SIREN_SECONDS.max)
    .default(SIREN_SECONDS.default),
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
  const region = alertSettingsSchema.shape.regionId.safeParse(o.regionId);
  const sirenSeconds = alertSettingsSchema.shape.sirenSeconds.safeParse(o.sirenSeconds);
  return {
    oblast: oblast.success ? oblast.data : d.oblast,
    regionId: region.success ? region.data : d.regionId,
    partialAsYellow: typeof o.partialAsYellow === 'boolean' ? o.partialAsYellow : d.partialAsYellow,
    siren: typeof o.siren === 'boolean' ? o.siren : d.siren,
    sirenSeconds: sirenSeconds.success ? sirenSeconds.data : d.sirenSeconds,
    showMap: typeof o.showMap === 'boolean' ? o.showMap : d.showMap,
  };
}

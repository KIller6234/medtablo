// Constants of the product `culture` (ADR 0053). No code runs at import.
export const CULTURE_PRODUCT = 'culture';

export const SHOW_STATUSES = ['scheduled', 'sold_out', 'cancelled', 'moved', 'free_entry'] as const;
export type ShowStatus = (typeof SHOW_STATUSES)[number];

/** Age limits the cabinet offers; any other text up to `ageLimit` characters is allowed. */
export const AGE_PRESETS = ['0+', '6+', '12+', '16+', '18+'] as const;

export const CULTURE_LIMITS = {
  venueName: 60,
  eventTitle: 100,
  kind: 40,
  ageLimit: 20,
  description: 160,
  price: 40,
  note: 120,
  title: 80,
  venues: 100,
  events: 2000,
  shows: 20_000,
  holidays: 200,
  holidayDays: 400,
  importRows: 10_000,
  capacityMax: 100_000,
  durationMax: 1440,
  horizonMin: 1,
  horizonMax: 7,
  horizonDefault: 3,
  /** The board keeps shows from this many days back and this many days ahead of the server day. */
  showsBackDays: 1,
  showsAheadDays: 8,
  /** The most shows one list of the cabinet carries (a longer one says it is cut). */
  listShows: 1000,
  /** The most shows one board state carries. */
  boardShows: 1500,
  /** A file row older than this many days before today is refused (`date_too_old`): a typo in the year. */
  importPastDays: 30,
  /** Own field values per show. */
  extraKeys: 10,
} as const;

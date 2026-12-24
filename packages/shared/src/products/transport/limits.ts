// Constants of the product `transport` (ADR 0054). No code runs at import.
export const TRANSPORT_PRODUCT = 'transport';

/** Statuses of a departure. `scheduled` on a change means "the status is not changed". */
export const TRANSPORT_STATUSES = [
  'scheduled',
  'boarding',
  'departed',
  'delayed',
  'cancelled',
  'arrived',
] as const;
export type TransportStatus = (typeof TRANSPORT_STATUSES)[number];

export const TRANSPORT_KINDS = ['bus', 'train', 'tram', 'metro', 'other'] as const;
export type TransportKind = (typeof TRANSPORT_KINDS)[number];

export const TRANSPORT_GROUPS = ['time', 'platform'] as const;
export type TransportGroup = (typeof TRANSPORT_GROUPS)[number];

/** Bit of a weekday in the mask of a departure: Monday = 1 ... Sunday = 64. */
export const ALL_DAYS = 127;

export const TRANSPORT_LIMITS = {
  stopName: 60,
  routeName: 60,
  carrier: 60,
  destination: 80,
  platform: 20,
  note: 120,
  title: 80,
  stops: 200,
  routes: 500,
  departures: 10_000,
  changes: 4000,
  holidays: 200,
  holidayDays: 400,
  importRows: 10_000,
  platformsMax: 99,
  delayMax: 1440,
  pageMin: 5,
  pageMax: 30,
  pageDefault: 10,
  soonMin: 1,
  soonMax: 60,
  soonDefault: 10,
  horizonMin: 1,
  horizonMax: 24,
  horizonDefault: 6,
  /** How long a departure that has left stays in the list, in minutes. */
  keepMin: 3,
  /** The board keeps changes from this many days back and this many days ahead of the server day. */
  changesBackDays: 2,
  changesAheadDays: 4,
  /** The most departures one list of the cabinet carries (a longer one says it is cut). */
  listDepartures: 1000,
  /** The most departure rows one board state carries. */
  boardDepartures: 3000,
  /** A dated file row older than this many days before today is refused (`date_too_old`). */
  importPastDays: 30,
  extraKeys: 10,
} as const;

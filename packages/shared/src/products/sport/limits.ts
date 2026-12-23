// Constants of the product `sport` (ADR 0052). No code runs at import.
export const SPORT_PRODUCT = 'sport';

export const SPORT_LIMITS = {
  venueName: 60,
  sectionName: 60,
  level: 40,
  coach: 80,
  note: 120,
  title: 80,
  venues: 100,
  sections: 200,
  sessions: 6000,
  changes: 3000,
  holidays: 200,
  holidayDays: 400,
  importRows: 6000,
  capacityMax: 10_000,
  ageMax: 99,
  /** The board keeps changes from this many days back and this many days ahead. */
  changesBackDays: 2,
  changesAheadDays: 60,
  /** Own field values per session. */
  extraKeys: 10,
} as const;

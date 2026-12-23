// Constants of the product `education` (ADR 0051). No code runs at import, so the player's main bundle can take the
// limits without the rest of the product.
export const EDU_PRODUCT = 'education';

export const EDU_LIMITS = {
  groupName: 40,
  subject: 80,
  teacher: 80,
  room: 16,
  note: 120,
  title: 80,
  groups: 200,
  bells: 14,
  lessons: 6000,
  substitutions: 5000,
  holidays: 200,
  holidayDays: 400,
  importRows: 6000,
  /** The board keeps substitutions from this many days back and this many days ahead. */
  subsBackDays: 2,
  subsAheadDays: 60,
  /** Own field values per lesson. */
  extraKeys: 10,
} as const;

export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;
export { WEEK_KINDS, daysBetween, type WeekKind } from '../common/calendar.js';

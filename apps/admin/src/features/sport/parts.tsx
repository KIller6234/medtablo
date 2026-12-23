import { t, tf } from '../../i18n/uk.js';
import type { SportSection } from '../../api/sport.js';

export const weekdayName = (d: number) => t(`sport.weekdays.d${d}` as 'sport.weekdays.d1');
export const weekName = (w: 'all' | 'odd' | 'even') => t(`sport.week.${w}`);

/** "6–9", "від 18", "до 12" or the dash; the table of the cabinet is Ukrainian. */
export function ageLabel(min: number | null, max: number | null): string {
  if (min === null && max === null) return t('sport.sections.noAge');
  if (min !== null && max !== null) return min === max ? `${min}` : `${min}–${max}`;
  return min !== null
    ? tf('sport.sections.ageFrom', { n: min })
    : tf('sport.sections.ageTo', { n: max ?? 0 });
}
export const sectionAge = (s: Pick<SportSection, 'ageMin' | 'ageMax'>) =>
  ageLabel(s.ageMin, s.ageMax);

export const numOrNull = (v: string): number | null => (v.trim() === '' ? null : Number(v));

import type { Floor } from '@medtablo/shared';
import { tf, type MessageKey } from '../../i18n/uk.js';

export const DAY_KEYS: readonly MessageKey[] = [
  'schedule.dayMon',
  'schedule.dayTue',
  'schedule.dayWed',
  'schedule.dayThu',
  'schedule.dayFri',
];

/** "Поверх 1 — Перший"; no name, or a name equal to the number, gives just "Поверх 1". */
export function floorOptionLabel(f: Floor, withName = true): string {
  const name = f.name.trim();
  return withName && name && name !== String(f.number)
    ? tf('schedule.floorLabelNamed', { n: f.number, name: f.name })
    : tf('schedule.floorLabel', { n: f.number });
}

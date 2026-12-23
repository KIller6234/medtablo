// Data of the demo club (ADR 0052): four venues, six sections and a week of sessions. Used by the seed, the
// screenshots and the e2e; it is not a real club.
import type { WeekKind } from '../common/calendar.js';

export const DEMO_VENUES = [
  { name: 'Басейн', capacity: 40 },
  { name: 'Великий зал', capacity: 60 },
  { name: 'Зал єдиноборств', capacity: 25 },
  { name: 'Стадіон', capacity: null },
] as const;

export const DEMO_SECTIONS = [
  { name: 'Плавання', ageMin: 6, ageMax: 12, level: 'Початківці' },
  { name: 'Волейбол', ageMin: 14, ageMax: 18, level: '' },
  { name: 'Баскетбол', ageMin: 10, ageMax: 14, level: '' },
  { name: 'Карате', ageMin: 7, ageMax: null, level: 'Усі рівні' },
  { name: 'Аеробіка', ageMin: 18, ageMax: null, level: 'Дорослі' },
  { name: 'Футбол', ageMin: 8, ageMax: 11, level: '' },
] as const;

export interface DemoSession {
  section: string;
  venue: string;
  weekday: number;
  startTime: string;
  endTime: string;
  coach: string;
  week: WeekKind;
  note: string;
}

const PLAN: readonly (readonly [string, string, readonly number[], string, string, string])[] = [
  ['Плавання', 'Басейн', [1, 3, 5], '16:00', '17:00', 'Коваленко О. М.'],
  ['Плавання', 'Басейн', [2, 4], '18:00', '19:00', 'Коваленко О. М.'],
  ['Волейбол', 'Великий зал', [1, 3], '18:00', '19:30', 'Бондаренко І. П.'],
  ['Баскетбол', 'Великий зал', [2, 4], '17:00', '18:30', 'Шевченко Т. В.'],
  ['Карате', 'Зал єдиноборств', [1, 3, 5], '17:30', '18:30', 'Мельник Н. О.'],
  ['Аеробіка', 'Зал єдиноборств', [2, 4], '19:00', '20:00', 'Ткаченко В. С.'],
  ['Футбол', 'Стадіон', [6], '10:00', '11:30', 'Олійник Д. Р.'],
  ['Футбол', 'Стадіон', [3], '16:30', '18:00', 'Олійник Д. Р.'],
];

export function demoSessions(): DemoSession[] {
  return PLAN.flatMap(([section, venue, days, startTime, endTime, coach]) =>
    days.map((weekday): DemoSession => ({
      section,
      venue,
      weekday,
      startTime,
      endTime,
      coach,
      week: 'all',
      note: '',
    })),
  );
}

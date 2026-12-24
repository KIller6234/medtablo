// Data of the demo venue (ADR 0053): three halls, eight events and the shows of a week around a given day.
// Used by the seed, the screenshots and the e2e; it is not a real venue.
import { addDays } from '../common/calendar.js';
import type { ShowStatus } from './limits.js';

export const CULTURE_DEMO_VENUES = [
  { name: 'Велика сцена', capacity: 450 },
  { name: 'Камерний зал', capacity: 120 },
  { name: 'Виставкова галерея', capacity: null },
] as const;

export const CULTURE_DEMO_EVENTS = [
  { title: 'Лісова пісня', kind: 'Вистава', ageLimit: '12+', durationMin: 150 },
  { title: 'Кіт у чоботях', kind: 'Дитяча вистава', ageLimit: '0+', durationMin: 70 },
  { title: 'Вечір фортепіанної музики', kind: 'Концерт', ageLimit: '6+', durationMin: 90 },
  { title: 'Ревізор', kind: 'Комедія', ageLimit: '16+', durationMin: 135 },
  { title: 'Українське бароко', kind: 'Виставка', ageLimit: '0+', durationMin: null },
  { title: 'Екскурсія «Закулісся театру»', kind: 'Екскурсія', ageLimit: '6+', durationMin: 60 },
  { title: 'Нічна вистава', kind: 'Драма', ageLimit: '18+', durationMin: 100 },
  { title: 'Зимові казки', kind: 'Свято', ageLimit: '0+', durationMin: 60 },
] as const;

export interface CultureDemoShow {
  event: string;
  venue: string;
  date: string;
  startTime: string;
  endTime: string;
  price: string;
  status: ShowStatus;
  note: string;
}

/** [event, venue, day offset from `today`, start, end, price, status, note] */
const PLAN: readonly (readonly [
  string,
  string,
  number,
  string,
  string,
  string,
  ShowStatus,
  string,
])[] = [
  ['Українське бароко', 'Виставкова галерея', 0, '10:00', '18:00', 'від 80 грн', 'scheduled', ''],
  ['Екскурсія «Закулісся театру»', 'Камерний зал', 0, '11:00', '12:00', '120 грн', 'scheduled', ''],
  ['Кіт у чоботях', 'Велика сцена', 0, '12:00', '13:10', '150 грн', 'sold_out', ''],
  [
    'Вечір фортепіанної музики',
    'Камерний зал',
    0,
    '17:00',
    '18:30',
    'від 200 грн',
    'scheduled',
    '',
  ],
  ['Лісова пісня', 'Велика сцена', 0, '18:30', '21:00', 'від 250 грн', 'scheduled', ''],
  ['Нічна вистава', 'Камерний зал', 0, '20:00', '21:40', '300 грн', 'cancelled', 'Захворів актор'],
  ['Ревізор', 'Велика сцена', 1, '18:00', '20:15', 'від 220 грн', 'scheduled', ''],
  ['Зимові казки', 'Камерний зал', 1, '12:00', '13:00', 'безкоштовно', 'free_entry', ''],
  ['Українське бароко', 'Виставкова галерея', 1, '10:00', '18:00', 'від 80 грн', 'scheduled', ''],
  ['Лісова пісня', 'Велика сцена', 2, '18:30', '21:00', 'від 250 грн', 'moved', 'На 28 грудня'],
  ['Кіт у чоботях', 'Велика сцена', 2, '11:00', '12:10', '150 грн', 'scheduled', ''],
  [
    'Вечір фортепіанної музики',
    'Камерний зал',
    3,
    '19:00',
    '20:30',
    'від 200 грн',
    'scheduled',
    '',
  ],
  ['Ревізор', 'Велика сцена', 4, '18:00', '20:15', 'від 220 грн', 'scheduled', ''],
  ['Зимові казки', 'Камерний зал', 5, '12:00', '13:00', 'безкоштовно', 'free_entry', ''],
  ['Нічна вистава', 'Камерний зал', 6, '20:00', '21:40', '300 грн', 'scheduled', ''],
];

export function cultureDemoShows(today: string): CultureDemoShow[] {
  return PLAN.map(([event, venue, offset, startTime, endTime, price, status, note]) => ({
    event,
    venue,
    date: addDays(today, offset),
    startTime,
    endTime,
    price,
    status,
    note,
  }));
}

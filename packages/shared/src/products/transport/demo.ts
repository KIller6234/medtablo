// Data of the demo station (ADR 0054): three stops, six routes and a week of departures. Used by the seed, the
// screenshots and the e2e; it is not a real timetable.
import type { TransportKind } from './limits.js';

export const TRANSPORT_DEMO_STOPS = [
  { name: 'Автовокзал «Центральний»', platforms: 6 },
  { name: 'Залізничний вокзал', platforms: 4 },
  { name: 'Зупинка «Площа Ринок»', platforms: null },
] as const;

export const TRANSPORT_DEMO_ROUTES: readonly {
  name: string;
  carrier: string;
  kind: TransportKind;
  destination: string;
}[] = [
  { name: '101', carrier: 'Міські перевезення', kind: 'bus', destination: 'Київ' },
  { name: '204', carrier: 'Захід-Транс', kind: 'bus', destination: 'Львів' },
  { name: '7', carrier: 'Міськелектротранс', kind: 'tram', destination: 'Залізничний вокзал' },
  { name: 'Поїзд 743К', carrier: 'Укрзалізниця', kind: 'train', destination: 'Одеса' },
  { name: 'Поїзд 92', carrier: 'Укрзалізниця', kind: 'train', destination: 'Харків' },
  { name: '15', carrier: 'Міські перевезення', kind: 'bus', destination: 'Аеропорт' },
];

export interface TransportDemoDeparture {
  route: string;
  stop: string;
  platform: string;
  /** Weekday mask. */
  days: number;
  time: string;
  arrive: string;
  status: 'scheduled' | 'boarding' | 'delayed' | 'cancelled';
  delayMin: number | null;
  note: string;
}

/** [route, stop, platform, days, time, arrival, status, delay, note] */
const PLAN: readonly (readonly [
  string,
  string,
  string,
  number,
  string,
  string,
  TransportDemoDeparture['status'],
  number | null,
  string,
])[] = [
  ['101', 'Автовокзал «Центральний»', '2', 127, '06:30', '10:15', 'scheduled', null, ''],
  ['101', 'Автовокзал «Центральний»', '2', 127, '09:30', '13:15', 'scheduled', null, ''],
  [
    '101',
    'Автовокзал «Центральний»',
    '2',
    127,
    '12:30',
    '16:15',
    'delayed',
    25,
    'Затримка на трасі',
  ],
  ['101', 'Автовокзал «Центральний»', '2', 127, '15:30', '19:15', 'scheduled', null, ''],
  ['101', 'Автовокзал «Центральний»', '2', 127, '18:30', '22:15', 'scheduled', null, ''],
  ['101', 'Автовокзал «Центральний»', '2', 127, '23:50', '03:30', 'scheduled', null, 'Нічний рейс'],
  ['204', 'Автовокзал «Центральний»', '4', 31, '07:15', '11:00', 'scheduled', null, ''],
  ['204', 'Автовокзал «Центральний»', '4', 31, '14:15', '18:00', 'boarding', null, ''],
  ['204', 'Автовокзал «Центральний»', '4', 31, '20:15', '00:00', 'scheduled', null, ''],
  [
    '204',
    'Автовокзал «Центральний»',
    '5',
    96,
    '09:00',
    '12:45',
    'cancelled',
    null,
    'Рейс скасовано',
  ],
  ['15', 'Автовокзал «Центральний»', '1', 127, '08:00', '08:40', 'scheduled', null, ''],
  ['15', 'Автовокзал «Центральний»', '1', 127, '13:00', '13:40', 'scheduled', null, ''],
  ['15', 'Автовокзал «Центральний»', '1', 127, '19:00', '19:40', 'scheduled', null, ''],
  ['Поїзд 743К', 'Залізничний вокзал', '1', 127, '05:40', '14:20', 'scheduled', null, ''],
  ['Поїзд 743К', 'Залізничний вокзал', '1', 127, '21:10', '06:00', 'scheduled', null, ''],
  ['Поїзд 92', 'Залізничний вокзал', '3', 127, '11:25', '19:10', 'scheduled', null, ''],
  ['Поїзд 92', 'Залізничний вокзал', '3', 127, '17:45', '01:30', 'scheduled', null, ''],
  ['7', 'Зупинка «Площа Ринок»', '', 127, '07:05', '', 'scheduled', null, ''],
  ['7', 'Зупинка «Площа Ринок»', '', 127, '07:20', '', 'scheduled', null, ''],
  ['7', 'Зупинка «Площа Ринок»', '', 127, '12:10', '', 'scheduled', null, ''],
  ['7', 'Зупинка «Площа Ринок»', '', 127, '18:40', '', 'scheduled', null, ''],
];

export function transportDemoDepartures(): TransportDemoDeparture[] {
  return PLAN.map(([route, stop, platform, days, time, arrive, status, delayMin, note]) => ({
    route,
    stop,
    platform,
    days,
    time,
    arrive,
    status,
    delayMin,
    note,
  }));
}

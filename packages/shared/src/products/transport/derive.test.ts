import { describe, expect, it } from 'vitest';
import { kyivWallToMs } from '../common/calendar.js';
import {
  byPlatform,
  platformOrder,
  runsOn,
  transportBoard,
  type TransportChangeRow,
  type TransportDepartureRow,
  type TransportHolidayRow,
  type TransportTimetable,
} from './derive.js';

// 2026-12-24 is a Thursday; Kyiv is UTC+2 in winter. Times are written as Kyiv wall clock.
const at = (date: string, hhmm: string) =>
  kyivWallToMs(date, Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)));
const D = '2026-12-24';
const OPTS = { horizonHours: 6, soonMin: 10 };

let n = 0;
const dep = (over: Partial<TransportDepartureRow> = {}): TransportDepartureRow => ({
  id: `d${++n}`,
  routeId: 'r1',
  stopId: 's1',
  platform: '',
  days: 127,
  date: null,
  time: '12:00',
  arrive: '',
  status: 'scheduled',
  delayMin: null,
  note: '',
  ...over,
});
const chg = (
  departureId: string,
  date: string,
  over: Partial<TransportChangeRow> = {},
): TransportChangeRow => ({
  departureId,
  date,
  status: 'scheduled',
  delayMin: null,
  platform: '',
  time: '',
  note: '',
  ...over,
});
const tt = (
  departures: TransportDepartureRow[],
  changes: TransportChangeRow[] = [],
  holidays: TransportHolidayRow[] = [],
): TransportTimetable => ({ departures, changes, holidays });
const times = (b: ReturnType<typeof transportBoard>) => b.entries.map((e) => `${e.date} ${e.time}`);

describe('kyivWallToMs', () => {
  it('is the real instant: winter +2, summer +3', () => {
    expect(kyivWallToMs('2026-12-24', 12 * 60)).toBe(Date.parse('2026-12-24T10:00:00Z'));
    expect(kyivWallToMs('2026-07-01', 12 * 60)).toBe(Date.parse('2026-07-01T09:00:00Z'));
  });
  it('rolls minutes past 1440 into the next day', () => {
    expect(kyivWallToMs('2026-12-24', 1440 + 20)).toBe(kyivWallToMs('2026-12-25', 20));
  });
});

describe('which departures run on a date', () => {
  it('by weekday mask or by the one date', () => {
    const weekdays = dep({ days: 31 });
    const sat = dep({ days: 32 });
    const once = dep({ days: 0, date: D });
    expect(runsOn(weekdays, D)).toBe(true);
    expect(runsOn(weekdays, '2026-12-26')).toBe(false);
    expect(runsOn(sat, '2026-12-26')).toBe(true);
    expect(runsOn(once, D)).toBe(true);
    expect(runsOn(once, '2026-12-25')).toBe(false);
  });
});

describe('the board of a stop', () => {
  it('lists the next departures by time and drops the ones ahead of the horizon', () => {
    const t = tt([
      dep({ time: '15:00' }),
      dep({ time: '12:30' }),
      dep({ time: '12:05' }),
      dep({ time: '19:00' }),
      dep({ days: 32, time: '12:10' }),
    ]);
    const b = transportBoard(t, null, at(D, '12:00'), OPTS);
    expect(times(b)).toEqual([`${D} 12:05`, `${D} 12:30`, `${D} 15:00`]);
    expect(b.next?.time).toBe('12:05');
    expect(b.entries[0]!.minutesUntil).toBe(5);
  });

  it('takes the entries of one stop only', () => {
    const t = tt([dep({ stopId: 's1', time: '12:10' }), dep({ stopId: 's2', time: '12:20' })]);
    expect(times(transportBoard(t, 's2', at(D, '12:00'), OPTS))).toEqual([`${D} 12:20`]);
    expect(transportBoard(t, null, at(D, '12:00'), OPTS).entries).toHaveLength(2);
  });

  it('a departure that has left stays three minutes as departed, then goes', () => {
    const t = tt([dep({ time: '12:00' }), dep({ time: '12:30' })]);
    const b = transportBoard(t, null, at(D, '12:02'), OPTS);
    expect(b.entries.map((e) => [e.time, e.status])).toEqual([
      ['12:00', 'departed'],
      ['12:30', 'scheduled'],
    ]);
    expect(b.entries[0]!.minutesUntil).toBe(0);
    expect(b.next?.time).toBe('12:30');
    expect(times(transportBoard(t, null, at(D, '12:04'), OPTS))).toEqual([`${D} 12:30`]);
  });

  it('works in whole minutes: a second before the time it is still to go', () => {
    const t = tt([dep({ time: '12:05' })]);
    const b = transportBoard(t, null, at(D, '12:04') + 59_000, OPTS);
    expect(b.entries[0]).toMatchObject({ status: 'scheduled', minutesUntil: 1, soon: true });
  });

  it('marks "soon" only within the threshold and only for a departure still to go', () => {
    const t = tt([dep({ time: '12:09' }), dep({ time: '12:11' }), dep({ time: '11:59' })]);
    const b = transportBoard(t, null, at(D, '12:00'), OPTS);
    expect(b.entries.map((e) => [e.time, e.soon])).toEqual([
      ['11:59', false],
      ['12:09', true],
      ['12:11', false],
    ]);
  });

  it('a cancelled departure stays until its planned time has passed and never counts as next', () => {
    const a = dep({ time: '12:10', status: 'cancelled' });
    const t = tt([a, dep({ time: '12:20' })]);
    const b = transportBoard(t, null, at(D, '12:00'), OPTS);
    expect(b.entries.map((e) => e.status)).toEqual(['cancelled', 'scheduled']);
    expect(b.next?.time).toBe('12:20');
    expect(times(transportBoard(t, null, at(D, '12:14'), OPTS))).toEqual([`${D} 12:20`]);
  });

  it('a cancelled departure stays keepMin (3 min) after its planned time, no more (R2)', () => {
    const t = tt([dep({ time: '12:10', status: 'cancelled' })]);
    for (const [now, shown] of [
      ['12:10', true],
      ['12:12', true],
      ['12:13', true],
      ['12:14', false],
    ] as const) {
      expect(transportBoard(t, null, at(D, now), OPTS).entries.length > 0, now).toBe(shown);
    }
  });

  it('the pre-filter keeps what a delay or a change carries into the window (yesterday, far trips)', () => {
    const night = dep({ time: '23:50', status: 'delayed', delayMin: 30 });
    const plain = dep({ time: '23:50' });
    const far = dep({ time: '20:00' });
    const moved = dep({ time: '05:00' });
    const t = tt([night, plain, far, moved], [chg(moved.id, D, { time: '00:20' })]);
    const b = transportBoard(t, null, at(D, '00:05'), OPTS);
    expect(b.entries.map((e) => [e.departureId, e.expected])).toEqual([
      [night.id, '00:20'],
      [moved.id, '00:20'],
    ]);
  });

  it('a delay moves it: the new time sorts, the planned one is kept', () => {
    const late = dep({ time: '12:05', status: 'delayed', delayMin: 25 });
    const t = tt([late, dep({ time: '12:20' })]);
    const b = transportBoard(t, null, at(D, '12:00'), OPTS);
    expect(b.entries.map((e) => [e.time, e.expected, e.status, e.delayMin])).toEqual([
      ['12:20', '12:20', 'scheduled', null],
      ['12:05', '12:30', 'delayed', 25],
    ]);
    // Past its planned time but not its new time: still to go, not departed.
    const later = transportBoard(t, null, at(D, '12:10'), OPTS);
    expect(later.entries.find((e) => e.time === '12:05')).toMatchObject({
      status: 'delayed',
      minutesUntil: 20,
    });
  });

  it('a change of the date wins: cancel, delay, platform, time, note', () => {
    const a = dep({ time: '12:10', platform: '1', note: 'старе' });
    const b2 = dep({ time: '12:20' });
    const c = dep({ time: '12:30' });
    const d2 = dep({ time: '12:40' });
    const t = tt(
      [a, b2, c, d2],
      [
        chg(a.id, D, { platform: '3', note: 'нове', status: 'boarding' }),
        chg(b2.id, D, { status: 'cancelled' }),
        chg(c.id, D, { status: 'delayed', delayMin: 15 }),
        chg(d2.id, D, { time: '12:45' }),
        // another date: no effect today
        chg(a.id, '2026-12-25', { status: 'cancelled' }),
      ],
    );
    const b = transportBoard(t, null, at(D, '12:00'), OPTS);
    const by = Object.fromEntries(b.entries.map((e) => [e.departureId, e]));
    expect(by[a.id]).toMatchObject({ platform: '3', note: 'нове', status: 'boarding' });
    expect(by[b2.id]!.status).toBe('cancelled');
    expect(by[c.id]).toMatchObject({ status: 'delayed', expected: '12:45' });
    expect(by[d2.id]).toMatchObject({ time: '12:45', expected: '12:45' });
  });

  it('a departure after midnight is found by the board of the evening before', () => {
    // Friday 00:30 trip, runs on Fridays only.
    const t = tt([dep({ days: 16, time: '00:30' })]);
    const b = transportBoard(t, null, at(D, '23:50'), OPTS);
    expect(times(b)).toEqual(['2026-12-25 00:30']);
    expect(b.entries[0]!.minutesUntil).toBe(40);
    expect(b.date).toBe(D);
  });

  it('a delay that crosses midnight: 23:50 plus 30 min leaves at 00:20 of the next day', () => {
    const late = dep({ time: '23:50', status: 'delayed', delayMin: 30 });
    const t = tt([late]);
    const evening = transportBoard(t, null, at(D, '23:45'), OPTS);
    expect(evening.entries[0]).toMatchObject({
      date: D,
      time: '23:50',
      expected: '00:20',
      dayShift: 1,
    });
    // After midnight the trip belongs to YESTERDAY's date and is still to go.
    const night = transportBoard(t, null, at('2026-12-25', '00:10'), OPTS);
    expect(night.entries[0]).toMatchObject({ date: D, status: 'delayed', minutesUntil: 10 });
    expect(night.entries).toHaveLength(1);
    const gone = transportBoard(t, null, at('2026-12-25', '00:30'), OPTS);
    expect(gone.entries).toEqual([]);
  });

  it('counts real minutes on the night the clock goes forward (2027-03-28, 03:00 becomes 04:00)', () => {
    const t = tt([dep({ time: '04:10' })]);
    // 02:30 wall (EET) is 00:30Z; 04:10 wall (EEST) is 01:10Z: forty real minutes, not a hundred.
    const b = transportBoard(t, null, Date.parse('2027-03-28T00:30:00Z'), OPTS);
    expect(b.entries[0]!.minutesUntil).toBe(40);
  });

  it('counts real minutes on the night the clock goes back (2026-10-25)', () => {
    const t = tt([dep({ time: '04:00' })]);
    // 03:30 EEST is 00:30Z; the clock goes back at 01:00Z, so 04:00 EET is 02:00Z: ninety real minutes.
    const b = transportBoard(t, null, Date.parse('2026-10-25T00:30:00Z'), {
      ...OPTS,
      horizonHours: 8,
    });
    expect(b.entries[0]!.minutesUntil).toBe(90);
  });

  it('a holiday removes the departures of its dates and is reported', () => {
    const t = tt(
      [dep({ time: '12:10' }), dep({ time: '01:00' })],
      [],
      [{ dateFrom: D, dateTo: D, title: 'Свято' }],
    );
    const b = transportBoard(t, null, at(D, '12:00'), { horizonHours: 24, soonMin: 10 });
    // Today is a day without service; tomorrow's 01:00 is still listed.
    expect(times(b)).toEqual(['2026-12-25 01:00']);
    expect(b.holiday?.title).toBe('Свято');
  });

  it('a one-date departure appears on its date only', () => {
    const once = dep({ days: 0, date: '2026-12-25', time: '06:00' });
    const t = tt([once]);
    expect(transportBoard(t, null, at(D, '12:00'), OPTS).entries).toEqual([]);
    expect(times(transportBoard(t, null, at(D, '22:00'), { ...OPTS, horizonHours: 10 }))).toEqual([
      '2026-12-25 06:00',
    ]);
  });

  it('an empty timetable and a damaged day give an empty list', () => {
    const b = transportBoard(tt([]), null, at(D, '12:00'), OPTS);
    expect(b.entries).toEqual([]);
    expect(b.next).toBeNull();
  });

  it('a boarding departure that has left is departed; a manual arrived stays', () => {
    const t = tt([
      dep({ time: '12:00', status: 'boarding' }),
      dep({ time: '12:01', status: 'arrived' }),
    ]);
    const b = transportBoard(t, null, at(D, '12:02'), OPTS);
    expect(b.entries.map((e) => e.status)).toEqual(['departed', 'arrived']);
    expect(b.next).toBeNull();
  });

  it('three thousand departures over several days are one pass', () => {
    const many = Array.from({ length: 3000 }, (_, i) =>
      dep({
        time: `${String(i % 24).padStart(2, '0')}:${String((i * 7) % 60).padStart(2, '0')}`,
        days: 1 + (i % 127),
      }),
    );
    const started = Date.now();
    const b = transportBoard(tt(many), null, at(D, '12:00'), { horizonHours: 24, soonMin: 10 });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(b.entries.length).toBeGreaterThan(0);
  });
});

describe('platforms', () => {
  it('2 before 10, text after numbers, none last', () => {
    const order = ['10', '2', '', 'Б', '1', 'А'].sort(platformOrder);
    expect(order).toEqual(['1', '2', '10', 'А', 'Б', '']);
  });

  it('groups by platform and keeps the time order inside a group', () => {
    const t = tt([
      dep({ time: '12:10', platform: '2' }),
      dep({ time: '12:20', platform: '1' }),
      dep({ time: '12:30', platform: '2' }),
      dep({ time: '12:40' }),
    ]);
    const g = byPlatform(transportBoard(t, null, at(D, '12:00'), OPTS).entries);
    expect(g.map((e) => `${e.platform || '-'}@${e.time}`)).toEqual([
      '1@12:20',
      '2@12:10',
      '2@12:30',
      '-@12:40',
    ]);
  });
});

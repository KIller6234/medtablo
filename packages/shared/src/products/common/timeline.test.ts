import { describe, expect, it } from 'vitest';
import { holidayIn, nowNextMany, type TimedEntry } from './timeline.js';
import { cutList } from './limits.js';

const e = (
  start: string | null,
  end: string | null,
  status = 'normal',
  id = '',
): TimedEntry & { id: string } => ({
  start,
  end,
  status,
  id: id || `${start}-${end}`,
});
const m = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

describe('nowNextMany', () => {
  const day = [e('09:00', '10:00'), e('09:30', '10:30'), e('12:00', '13:00'), e('12:00', '12:45')];
  it('none for an empty day or a day of untimed entries', () => {
    expect(nowNextMany([], 600).state).toBe('none');
    expect(nowNextMany([e(null, null)], 600)).toMatchObject({
      state: 'none',
      current: [],
      next: [],
    });
  });
  it('before the first start: next is every entry of the earliest start', () => {
    const r = nowNextMany(day, m('08:00'));
    expect(r).toMatchObject({ state: 'before', minutesLeft: 60 });
    expect(r.current).toEqual([]);
    expect(r.next.map((x) => x.id)).toEqual(['09:00-10:00']);
  });
  it('lists every running entry; the start minute is in, the end minute is out', () => {
    expect(nowNextMany(day, m('09:30')).current.map((x) => x.id)).toEqual([
      '09:00-10:00',
      '09:30-10:30',
    ]);
    expect(nowNextMany(day, m('09:30')).minutesLeft).toBe(30);
    expect(nowNextMany(day, m('10:00')).current.map((x) => x.id)).toEqual(['09:30-10:30']);
    expect(nowNextMany(day, m('10:30')).state).toBe('break');
  });
  it('next gathers all entries that start together; a break counts down to them', () => {
    const r = nowNextMany(day, m('11:00'));
    expect(r).toMatchObject({ state: 'break', minutesLeft: 60 });
    expect(r.next.map((x) => x.id)).toEqual(['12:00-12:45', '12:00-13:00']);
  });
  it('after the last end and at the edges of the day', () => {
    expect(nowNextMany(day, m('13:00')).state).toBe('after');
    expect(nowNextMany(day, 0).state).toBe('before');
    expect(nowNextMany(day, 23 * 60 + 59).state).toBe('after');
  });
  it('skips cancelled and moved entries, never skips changed ones', () => {
    const r = nowNextMany(
      [
        e('09:00', '10:00', 'cancelled'),
        e('09:00', '10:00', 'moved'),
        e('09:00', '10:00', 'changed'),
      ],
      m('09:10'),
    );
    expect(r.current.map((x) => x.status)).toEqual(['changed']);
    expect(nowNextMany([e('09:00', '10:00', 'cancelled')], m('09:10')).state).toBe('none');
  });
});

describe('holidayIn and cutList', () => {
  it('finds the holiday of a date, ends included', () => {
    const h = [{ dateFrom: '2026-12-24', dateTo: '2026-12-26' }];
    expect(holidayIn(h, '2026-12-24')).toBe(h[0]);
    expect(holidayIn(h, '2026-12-26')).toBe(h[0]);
    expect(holidayIn(h, '2026-12-27')).toBeNull();
    expect(holidayIn([], '2026-12-24')).toBeNull();
  });
  it('cuts a list one row over the limit and says so', () => {
    expect(cutList([1, 2, 3], 3)).toEqual({ items: [1, 2, 3], truncated: false });
    expect(cutList([1, 2, 3, 4], 3)).toEqual({ items: [1, 2, 3], truncated: true });
    expect(cutList([], 3)).toEqual({ items: [], truncated: false });
  });
});

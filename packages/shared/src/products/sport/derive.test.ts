import { describe, expect, it } from 'vitest';
import {
  ageText,
  sportVenueDays,
  nextSessionDate,
  sportDay,
  sportDayEntries,
  type SportChangeRow,
  type SportSessionRow,
  type SportTimetable,
} from './derive.js';

// Wed 2026-12-23. Kyiv is UTC+2 in winter, UTC+3 in summer.
const kyiv = (iso: string, offset = 2) => Date.parse(`${iso}:00Z`) - offset * 3_600_000;
const s = (id: string, over: Partial<SportSessionRow> = {}): SportSessionRow => ({
  id,
  sectionId: 'sec',
  venueId: 'pool',
  weekday: 3,
  start: '18:00',
  end: '19:00',
  coach: '',
  week: 'all',
  note: '',
  ...over,
});
const tt = (
  sessions: SportSessionRow[],
  changes: SportChangeRow[] = [],
  extra: Partial<SportTimetable> = {},
): SportTimetable => ({ sessions, changes, holidays: [], swapParity: false, ...extra });
const ch = (sessionId: string, over: Partial<SportChangeRow> = {}): SportChangeRow => ({
  sessionId,
  date: '2026-12-23',
  cancelled: false,
  venueId: null,
  coach: '',
  start: '',
  end: '',
  note: '',
  ...over,
});

describe('the day of a venue', () => {
  it('takes the weekday, the venue and orders by time', () => {
    const t = tt([
      s('late', { start: '20:00', end: '21:00' }),
      s('early', { start: '08:00', end: '09:00' }),
      s('other-venue', { venueId: 'gym' }),
      s('tuesday', { weekday: 2 }),
    ]);
    expect(sportDayEntries(t, '2026-12-23', 'pool').map((e) => e.sessionId)).toEqual([
      'early',
      'late',
    ]);
    expect(sportDayEntries(t, '2026-12-23', null).map((e) => e.sessionId)).toHaveLength(3);
    expect(sportDayEntries(t, '2026-12-23', 'nowhere')).toEqual([]);
  });
  it('week parity: odd weeks and even weeks, the flag swaps them, the count never breaks over a year with 53 weeks', () => {
    const odd = s('o', { week: 'odd' });
    const even = s('e', { week: 'even' });
    const ids = (date: string, swap = false) =>
      sportDayEntries(tt([odd, even], [], { swapParity: swap }), date, null).map(
        (e) => e.sessionId,
      );
    // The count starts at the Monday 2025-12-29 (odd); 2026-12-23 is in the 52nd week of the count (even).
    expect(ids('2026-12-23')).toEqual(['e']);
    expect(ids('2026-12-30')).toEqual(['o']);
    expect(ids('2026-12-23', true)).toEqual(['o']);
    // 2026-W53 (12-28..01-03) and 2027-W01 (01-04): ISO would put two odd weeks side by side, the count alternates.
    const wed = (date: string) =>
      sportDayEntries(
        tt(
          [odd, even].map((x) => ({
            ...x,
            weekday: new Date(`${date}T00:00:00Z`).getUTCDay() || 7,
          })),
        ),
        date,
        null,
      )[0]!.sessionId;
    expect(wed('2026-12-30')).not.toBe(wed('2027-01-06'));
  });
  it('a holiday empties the day', () => {
    const t = tt([s('a')], [], {
      holidays: [{ dateFrom: '2026-12-22', dateTo: '2026-12-24', title: 'Змагання' }],
    });
    expect(sportDayEntries(t, '2026-12-23', null)).toEqual([]);
    expect(sportDay(t, null, kyiv('2026-12-23T18:30')).holiday?.title).toBe('Змагання');
  });
});

describe('cancellations and changes on a date', () => {
  it('a cancelled session stays in the list, struck, with its own time', () => {
    const e = sportDayEntries(
      tt([s('a', { coach: 'Іваненко' })], [ch('a', { cancelled: true })]),
      '2026-12-23',
      'pool',
    );
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ status: 'cancelled', start: '18:00', coach: 'Іваненко' });
  });
  it('a change of another date does not apply', () => {
    const e = sportDayEntries(
      tt([s('a')], [ch('a', { date: '2026-12-30', cancelled: true })]),
      '2026-12-23',
      null,
    );
    expect(e[0]!.status).toBe('normal');
  });
  it('a new coach and a shifted time make a "changed" entry', () => {
    const e = sportDayEntries(
      tt(
        [s('a', { coach: 'Стара' })],
        [ch('a', { coach: 'Нова', start: '19:00', end: '20:00', note: 'Перенесли' })],
      ),
      '2026-12-23',
      'pool',
    );
    expect(e[0]).toMatchObject({
      status: 'changed',
      coach: 'Нова',
      start: '19:00',
      end: '20:00',
      note: 'Перенесли',
    });
  });
  it('a new coach or note drops the old translations of that field in every language', () => {
    const base = s('a', {
      coach: 'Стара',
      note: 'Стара примітка',
      tr: { en: { coach: 'Old', note: 'Old note', section: 'Keep' }, de: { coach: 'Alt' } },
    });
    const [e] = sportDayEntries(
      tt([base], [ch('a', { coach: 'Нова', tr: { en: { coach: 'New' } } })]),
      '2026-12-23',
      'pool',
    );
    // The coach translation is the change's; the note translation (not changed) stays; de lost its only field.
    expect(e!.tr).toEqual({ en: { coach: 'New', note: 'Old note', section: 'Keep' } });
    const [n] = sportDayEntries(
      tt([base], [ch('a', { note: 'Нова примітка' })]),
      '2026-12-23',
      'pool',
    );
    expect(n!.tr).toEqual({ en: { coach: 'Old', section: 'Keep' }, de: { coach: 'Alt' } });
    // A cancellation with its own note drops the old note translations too.
    const [c] = sportDayEntries(
      tt([base], [ch('a', { cancelled: true, note: 'Хвороба' })]),
      '2026-12-23',
      'pool',
    );
    expect(c!.tr?.en).toEqual({ coach: 'Old', section: 'Keep' });
  });

  it('a move to another venue: "moved" in the old one, "changed" in the new one', () => {
    const t = tt([s('a')], [ch('a', { venueId: 'gym' })]);
    const old = sportDayEntries(t, '2026-12-23', 'pool');
    const fresh = sportDayEntries(t, '2026-12-23', 'gym');
    expect(old).toHaveLength(1);
    expect(old[0]).toMatchObject({ status: 'moved', movedTo: 'gym', venueId: 'pool' });
    expect(fresh[0]).toMatchObject({ status: 'changed', movedFrom: 'pool', venueId: 'gym' });
    expect(sportDayEntries(t, '2026-12-23', null)).toHaveLength(2);
  });
  it('a change to the same venue is not a move', () => {
    const e = sportDayEntries(
      tt([s('a')], [ch('a', { venueId: 'pool', coach: 'Нова' })]),
      '2026-12-23',
      'pool',
    );
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ status: 'changed', movedFrom: null });
  });
});

describe('now and next in a venue', () => {
  const day = tt([
    s('a', { start: '09:00', end: '10:00' }),
    s('b', { start: '09:30', end: '10:30' }),
    s('c', { start: '18:00', end: '19:00' }),
    s('d', { start: '23:00', end: '23:59' }),
  ]);
  const at = (hhmm: string) => sportDay(day, 'pool', kyiv(`2026-12-23T${hhmm}`)).now;
  it('before, during (both running), break, after', () => {
    expect(at('08:59')).toMatchObject({ state: 'before', minutesLeft: 1 });
    expect(at('09:30').current.map((e) => e.sessionId)).toEqual(['a', 'b']);
    expect(at('10:30')).toMatchObject({ state: 'break' });
    expect(at('10:30').next.map((e) => e.sessionId)).toEqual(['c']);
    expect(at('23:59').state).toBe('after');
  });
  it('the night: nothing runs at 00:00 and 03:00, the first session is next', () => {
    expect(at('00:00')).toMatchObject({ state: 'before', minutesLeft: 540 });
    expect(at('03:00').next.map((e) => e.sessionId)).toEqual(['a']);
  });
  it('a cancelled session is never "now" or "next"', () => {
    const t = tt(
      [s('a', { start: '09:00', end: '10:00' }), s('b', { start: '11:00', end: '12:00' })],
      [ch('a', { cancelled: true })],
    );
    const r = sportDay(t, 'pool', kyiv('2026-12-23T09:30')).now;
    expect(r.state).toBe('before');
    expect(r.next.map((e) => e.sessionId)).toEqual(['b']);
  });
  it('uses the Kyiv day: 23:30 UTC on the 22nd is already the 23rd in winter, summer time moves the day later', () => {
    expect(sportDay(day, 'pool', Date.parse('2026-12-22T22:30:00Z')).date).toBe('2026-12-23');
    expect(sportDay(day, 'pool', Date.parse('2026-12-22T21:59:00Z')).date).toBe('2026-12-22');
    expect(sportDay(day, 'pool', Date.parse('2026-07-14T21:30:00Z')).date).toBe('2026-07-15');
  });
  it('across the change of the clock the minute of the day follows Kyiv time', () => {
    // 2026-03-29: Kyiv goes from +2 to +3 at 01:00 UTC. 01:30 UTC is 04:30 Kyiv.
    const t = tt([s('x', { weekday: 7, start: '04:00', end: '05:00' })]);
    expect(sportDay(t, 'pool', Date.parse('2026-03-29T01:30:00Z')).now.state).toBe('during');
    expect(sportDay(t, 'pool', Date.parse('2026-03-29T00:30:00Z')).now.state).toBe('before');
  });
});

describe('several venues at once', () => {
  it('gives each venue the same day as asking one by one', () => {
    const table = tt(
      [
        s('a'),
        s('b', { venueId: 'hall', start: '09:00', end: '10:00' }),
        s('c', { venueId: 'gym' }),
      ],
      [ch('c', { cancelled: true })],
    );
    const ms = kyiv('2026-12-23T18:30');
    const many = sportVenueDays(table, ms, ['pool', 'hall', 'gym', 'empty']);
    for (const id of ['pool', 'hall', 'gym', 'empty']) {
      const one = sportDay(table, id, ms);
      expect(many.days.get(id)!.entries).toEqual(one.entries);
      expect(many.days.get(id)!.now).toEqual(one.now);
    }
    expect(many.days.get('empty')!.entries).toEqual([]);
  });
});

describe('the next day with sessions', () => {
  it('skips days without sessions and cancelled-only days; null when nothing within a week', () => {
    const t = tt([s('fri', { weekday: 5 })], [ch('fri', { date: '2026-12-25', cancelled: true })]);
    expect(nextSessionDate(t, 'pool', '2026-12-23')).toBe('2027-01-01');
    expect(nextSessionDate(tt([]), 'pool', '2026-12-23')).toBeNull();
  });
});

describe('ageText', () => {
  it('writes a range, one end, none, in Ukrainian and English', () => {
    expect(ageText('uk', 6, 9)).toBe('6–9 р.');
    expect(ageText('uk', 6, 6)).toBe('6 р.');
    expect(ageText('uk', 18, null)).toBe('від 18 р.');
    expect(ageText('uk', null, 12)).toBe('до 12 р.');
    expect(ageText('en', 6, 9)).toBe('ages 6–9');
    expect(ageText('en', 18, null)).toBe('ages 18+');
    expect(ageText('en', null, 12)).toBe('up to 12');
    expect(ageText('uk', null, null)).toBe('');
    expect(ageText('de', 6, 9)).toBe('6–9 р.');
  });
});

import { describe, expect, it } from 'vitest';
import {
  cultureBoardDay,
  cultureDayEntries,
  endFromDuration,
  isOffShow,
  showsByDate,
  type CultureShowRow,
  type CultureTimetable,
} from './derive.js';
import { cultureTimetableOf, playerCultureSchema, type PlayerCulture } from './player.js';
import { cultureText, CULTURE_BOARD_KEYS, CULTURE_BOARD_TEXT } from './i18n.js';
import { cultureDemoShows } from './demo.js';

// Wed 2026-12-23. Kyiv is UTC+2 in winter, UTC+3 in summer.
const kyiv = (iso: string, offset = 2) => Date.parse(`${iso}:00Z`) - offset * 3_600_000;
const sh = (id: string, over: Partial<CultureShowRow> = {}): CultureShowRow => ({
  id,
  eventId: 'ev',
  venueId: 'big',
  date: '2026-12-23',
  start: '18:00',
  end: '19:00',
  price: '',
  status: 'scheduled',
  note: '',
  ...over,
});
const tt = (
  shows: CultureShowRow[],
  holidays: CultureTimetable['holidays'] = [],
): CultureTimetable => ({
  shows,
  holidays,
});

describe('endFromDuration', () => {
  it('adds the duration, caps at 23:59 and never gives an end that is not later than the start', () => {
    expect(endFromDuration('18:00', 90)).toBe('19:30');
    expect(endFromDuration('23:30', 120)).toBe('23:59');
    expect(endFromDuration('23:59', 30)).toBeNull();
    expect(endFromDuration('18:00', null)).toBeNull();
    expect(endFromDuration('18:00', 0)).toBeNull();
    expect(endFromDuration('00:00', 1)).toBe('00:01');
  });
});

describe('cultureDayEntries', () => {
  it('lists the shows of the date and the hall, sorted by start, end and event', () => {
    const t = tt([
      sh('c', { start: '20:00', end: '21:00' }),
      sh('a', { start: '12:00', end: '13:00' }),
      sh('b', { start: '12:00', end: '12:30', venueId: 'small' }),
      sh('x', { date: '2026-12-24' }),
    ]);
    expect(cultureDayEntries(t, '2026-12-23', null).map((e) => e.showId)).toEqual(['b', 'a', 'c']);
    expect(cultureDayEntries(t, '2026-12-23', 'big').map((e) => e.showId)).toEqual(['a', 'c']);
    expect(cultureDayEntries(t, '2026-12-25', null)).toEqual([]);
  });
  it('a closed day has no shows', () => {
    const t = tt(
      [sh('a')],
      [{ dateFrom: '2026-12-22', dateTo: '2026-12-23', title: 'Санітарний день' }],
    );
    expect(cultureDayEntries(t, '2026-12-23', null)).toEqual([]);
  });
  it('groups by date once and keeps every row', () => {
    const m = showsByDate([sh('a'), sh('b'), sh('c', { date: '2026-12-24' })]);
    expect([...m.keys()]).toEqual(['2026-12-23', '2026-12-24']);
    expect(m.get('2026-12-23')).toHaveLength(2);
  });
});

describe('cultureBoardDay: now and next', () => {
  const t = tt([
    sh('a', { start: '12:00', end: '13:00' }),
    sh('b', { start: '12:30', end: '14:00', venueId: 'small' }),
    sh('c', { start: '18:00', end: '20:00' }),
    sh('d', { start: '18:00', end: '19:00', venueId: 'small' }),
  ]);
  it('before the first show: nothing runs and next is the earliest start', () => {
    const d = cultureBoardDay(t, null, kyiv('2026-12-23T09:00'), 1);
    expect(d.now.state).toBe('before');
    expect(d.now.current).toEqual([]);
    expect(d.now.next.map((e) => e.showId)).toEqual(['a']);
    expect(d.now.minutesLeft).toBe(180);
  });
  it('lists every running show of every hall, the start minute in and the end minute out', () => {
    const d = cultureBoardDay(t, null, kyiv('2026-12-23T12:30'), 1);
    expect(d.now.current.map((e) => e.showId)).toEqual(['a', 'b']);
    expect(d.now.minutesLeft).toBe(30);
    expect(
      cultureBoardDay(t, null, kyiv('2026-12-23T13:00'), 1).now.current.map((e) => e.showId),
    ).toEqual(['b']);
  });
  it('a break counts down to the next start; after the last end the day is over', () => {
    const d = cultureBoardDay(t, null, kyiv('2026-12-23T15:00'), 1);
    expect(d.now).toMatchObject({ state: 'break', minutesLeft: 180 });
    expect(d.now.next.map((e) => e.showId)).toEqual(['d', 'c']);
    expect(cultureBoardDay(t, null, kyiv('2026-12-23T20:00'), 1).now.state).toBe('after');
  });
  it('a hall screen sees its own hall only', () => {
    const d = cultureBoardDay(t, 'small', kyiv('2026-12-23T12:40'), 1);
    expect(d.now.current.map((e) => e.showId)).toEqual(['b']);
    expect(d.entries.map((e) => e.showId)).toEqual(['b', 'd']);
  });
  it('cancelled and moved shows are never now or next; sold out and free entry are', () => {
    const s = tt([
      sh('x', { status: 'cancelled' }),
      sh('y', { status: 'moved' }),
      sh('z', { status: 'sold_out' }),
      sh('w', { status: 'free_entry', start: '18:00', end: '18:30' }),
    ]);
    const d = cultureBoardDay(s, null, kyiv('2026-12-23T18:10'), 1);
    expect(d.now.current.map((e) => e.status)).toEqual(['free_entry', 'sold_out']);
    expect(
      cultureBoardDay(tt([sh('x', { status: 'cancelled' })]), null, kyiv('2026-12-23T18:10'), 1).now
        .state,
    ).toBe('none');
    expect(isOffShow('cancelled') && isOffShow('moved') && !isOffShow('sold_out')).toBe(true);
  });
  it('an empty day, a day of the edge minutes and midnight of Kyiv', () => {
    expect(cultureBoardDay(tt([]), null, kyiv('2026-12-23T12:00'), 3)).toMatchObject({
      entries: [],
      poster: [],
    });
    const night = tt([
      sh('n', { start: '23:30', end: '23:59' }),
      sh('m', { date: '2026-12-24', start: '00:00', end: '00:30' }),
    ]);
    // 23:59 Kyiv: the late show ended one minute ago... still running at 23:58, over at 23:59.
    expect(
      cultureBoardDay(night, null, kyiv('2026-12-23T23:58'), 1).now.current.map((e) => e.showId),
    ).toEqual(['n']);
    expect(cultureBoardDay(night, null, kyiv('2026-12-23T23:59'), 1).now.state).toBe('after');
    // One minute later it is the next day in Kyiv: that day's show is "now".
    const next = cultureBoardDay(night, null, kyiv('2026-12-24T00:00'), 1);
    expect(next.date).toBe('2026-12-24');
    expect(next.now.current.map((e) => e.showId)).toEqual(['m']);
  });
  it('the day changes at Kyiv midnight, in winter and in summer (UTC+2 and UTC+3)', () => {
    const t2 = tt([sh('w', { date: '2026-12-24' }), sh('s', { date: '2026-07-02' })]);
    expect(cultureBoardDay(t2, null, Date.parse('2026-12-23T21:59:00Z'), 1).date).toBe(
      '2026-12-23',
    );
    expect(cultureBoardDay(t2, null, Date.parse('2026-12-23T22:00:00Z'), 1).date).toBe(
      '2026-12-24',
    );
    expect(cultureBoardDay(t2, null, Date.parse('2026-07-01T20:59:00Z'), 1).date).toBe(
      '2026-07-01',
    );
    expect(cultureBoardDay(t2, null, Date.parse('2026-07-01T21:00:00Z'), 1).date).toBe(
      '2026-07-02',
    );
  });
  it('the days of the clock change: 29 March 2026 (03:00 -> 04:00) and 25 October 2026 (04:00 -> 03:00)', () => {
    const t3 = tt([
      sh('spring', { date: '2026-03-29', start: '04:30', end: '05:30' }),
      sh('autumn', { date: '2026-10-25', start: '03:30', end: '04:30' }),
    ]);
    // 2026-03-29T01:30Z is 04:30 EEST: the show runs.
    expect(
      cultureBoardDay(t3, null, Date.parse('2026-03-29T01:30:00Z'), 1).now.current.map(
        (e) => e.showId,
      ),
    ).toEqual(['spring']);
    // The hour 03:xx does not exist that day: 00:59Z is 02:59 EET, 01:00Z is already 04:00 EEST.
    expect(cultureBoardDay(t3, null, Date.parse('2026-03-29T00:59:00Z'), 1).now.state).toBe(
      'before',
    );
    // 2026-10-25T00:30Z is 03:30 EEST (summer time): the show runs; an hour later the clock is 03:30 EET again.
    expect(
      cultureBoardDay(t3, null, Date.parse('2026-10-25T00:30:00Z'), 1).now.current.map(
        (e) => e.showId,
      ),
    ).toEqual(['autumn']);
    expect(
      cultureBoardDay(t3, null, Date.parse('2026-10-25T01:30:00Z'), 1).now.current.map(
        (e) => e.showId,
      ),
    ).toEqual(['autumn']);
  });
});

describe('cultureBoardDay: the poster', () => {
  const t = tt([
    sh('past', { start: '09:00', end: '10:00' }),
    sh('live', { start: '11:00', end: '13:00' }),
    sh('soon', { start: '18:00', end: '19:00' }),
    sh('off', { start: '19:00', end: '20:00', status: 'cancelled' }),
    sh('d1', { date: '2026-12-24', start: '10:00', end: '11:00' }),
    sh('d2', { date: '2026-12-25', start: '10:00', end: '11:00' }),
    sh('d3', { date: '2026-12-26', start: '10:00', end: '11:00' }),
  ]);
  const ids = (h: number, at = '2026-12-23T12:00') =>
    cultureBoardDay(t, null, kyiv(at), h).poster.map((r) => `${r.offset}:${r.entry.showId}`);
  it('today keeps what has not ended, then the following days up to the horizon', () => {
    expect(ids(1)).toEqual(['0:live', '0:soon', '0:off']);
    expect(ids(2)).toEqual(['0:live', '0:soon', '0:off', '1:d1']);
    expect(ids(7)).toEqual(['0:live', '0:soon', '0:off', '1:d1', '2:d2', '3:d3']);
  });
  it('a horizon outside 1..7 is clamped', () => {
    expect(ids(0)).toEqual(ids(1));
    expect(ids(99)).toEqual(ids(7));
  });
  it('a closed day is left out of the poster and the day itself says so', () => {
    const closed = tt(t.shows as CultureShowRow[], [
      { dateFrom: '2026-12-24', dateTo: '2026-12-24', title: 'Санітарний день' },
    ]);
    expect(
      cultureBoardDay(closed, null, kyiv('2026-12-23T12:00'), 3).poster.map((r) => r.entry.showId),
    ).toEqual(['live', 'soon', 'off', 'd2']);
    const today = cultureBoardDay(closed, null, kyiv('2026-12-24T12:00'), 3);
    expect(today.holiday?.title).toBe('Санітарний день');
    expect(today.entries).toEqual([]);
    expect(today.poster.map((r) => r.entry.showId)).toEqual(['d2', 'd3']);
  });
  it('a show of the day after tomorrow is not in a two-day poster; the end minute leaves it', () => {
    expect(ids(2, '2026-12-23T19:00')).toEqual(['0:off', '1:d1']);
    expect(ids(1, '2026-12-23T20:00')).toEqual([]);
  });
});

describe('texts and the player block', () => {
  it('has the same keys in Ukrainian and English and replaces the arguments', () => {
    for (const key of CULTURE_BOARD_KEYS) {
      expect(CULTURE_BOARD_TEXT.uk[key], key).toBeTruthy();
      expect(CULTURE_BOARD_TEXT.en[key], key).toBeTruthy();
    }
    expect(cultureText('uk', 'minutesLeft', 5)).toBe('до кінця 5 хв');
    expect(cultureText('en', 'minutesLeft', 5)).toBe('5 min left');
    expect(cultureText('de', 'soldOut')).toBe('Квитків немає');
    expect(cultureText('en', 'soldOut')).toBe('Sold out');
    expect(cultureText('en', 'freeEntry')).toBe('Free entry');
    expect(cultureText('uk', 'inHall', 'Велика')).toBe('зал «Велика»');
    expect(cultureText('uk', 'ageLimit', '12+')).toBe('Вікове обмеження: 12+');
    expect(cultureText('en', 'ageLimit', '12+')).toBe('Age limit: 12+');
  });
  it('turns the compact block into a timetable with the same order', () => {
    const block: PlayerCulture = {
      own: null,
      hz: 3,
      venues: [{ name: 'Велика' }],
      events: [{ t: 'Лісова пісня', a: '12+' }],
      shows: [
        { n: 0, v: 0, d: '2026-12-23', f: '18:00', e: '19:00', s: 3, p: '100 грн', o: 'Нова дата' },
        { n: 0, v: 0, d: '2026-12-24', f: '18:00', e: '19:00' },
      ],
      holidays: [{ from: '2026-12-25', to: '2026-12-25', title: 'Вихідний' }],
    };
    expect(playerCultureSchema.safeParse(block).success).toBe(true);
    const x = cultureTimetableOf(block);
    expect(x.shows.map((s) => [s.id, s.eventId, s.venueId, s.status, s.price, s.note])).toEqual([
      ['0', '0', '0', 'moved', '100 грн', 'Нова дата'],
      ['1', '0', '0', 'scheduled', '', ''],
    ]);
    expect(x.holidays).toEqual([
      { dateFrom: '2026-12-25', dateTo: '2026-12-25', title: 'Вихідний' },
    ]);
  });
  it('refuses a damaged block: a bad status code, a horizon out of range, too long a text', () => {
    const base: PlayerCulture = {
      own: null,
      hz: 3,
      venues: [],
      events: [],
      shows: [],
      holidays: [],
    };
    expect(playerCultureSchema.safeParse({ ...base, hz: 0 }).success).toBe(false);
    expect(playerCultureSchema.safeParse({ ...base, hz: 8 }).success).toBe(false);
    const show = { n: 0, v: 0, d: '2026-12-23', f: '18:00', e: '19:00' };
    expect(playerCultureSchema.safeParse({ ...base, shows: [{ ...show, s: 9 }] }).success).toBe(
      false,
    );
    expect(playerCultureSchema.safeParse({ ...base, shows: [{ ...show, s: 0 }] }).success).toBe(
      false,
    );
    expect(
      playerCultureSchema.safeParse({ ...base, events: [{ t: 'x'.repeat(500) }] }).success,
    ).toBe(false);
    expect(playerCultureSchema.safeParse({ ...base, extra: 1 }).success).toBe(true);
  });
});

describe('the demo shows', () => {
  it('are dated from the given day and refer to the demo events and halls', () => {
    const shows = cultureDemoShows('2026-12-23');
    expect(shows.length).toBeGreaterThan(10);
    expect(shows[0]!.date).toBe('2026-12-23');
    expect(shows.every((s) => s.startTime < s.endTime)).toBe(true);
    expect(new Set(shows.map((s) => s.status)).size).toBeGreaterThanOrEqual(4);
  });
});

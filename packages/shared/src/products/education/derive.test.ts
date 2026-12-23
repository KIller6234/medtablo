import { describe, expect, it } from 'vitest';
import {
  addDays,
  dayEntries,
  groupDay,
  holidayOn,
  isoWeek,
  kyivMoment,
  kyivOffset,
  nextLessonDate,
  nowNext,
  weekKindOf,
  type Timetable,
} from './derive.js';

const bells = [
  { number: 1, startTime: '08:30', endTime: '09:15' },
  { number: 2, startTime: '09:25', endTime: '10:10' },
  { number: 3, startTime: '10:20', endTime: '11:05' },
];
const lesson = (
  over: Partial<Timetable['lessons'][number]> = {},
): Timetable['lessons'][number] => ({
  groupId: 'g1',
  weekday: 3,
  lessonNumber: 1,
  subject: 'Математика',
  teacher: 'Іваненко',
  room: '12',
  week: 'all',
  ...over,
});
const base = (over: Partial<Timetable> = {}): Timetable => ({
  bells,
  lessons: [lesson(), lesson({ lessonNumber: 2, subject: 'Фізика' })],
  substitutions: [],
  holidays: [],
  swapParity: false,
  ...over,
});
// 2026-12-23 is a Wednesday (weekday 3), ISO week 52. Kyiv is UTC+2 in winter.
const at = (hhmm: string, date = '2026-12-23') => Date.parse(`${date}T${hhmm}:00+02:00`);

describe('kyivMoment', () => {
  it('uses UTC+2 in winter and UTC+3 in summer', () => {
    expect(kyivOffset(Date.UTC(2026, 0, 15))).toBe(120);
    expect(kyivOffset(Date.UTC(2026, 6, 15))).toBe(180);
  });
  it('switches at 01:00 UTC on the last Sundays of March and October', () => {
    expect(kyivMoment(Date.UTC(2026, 2, 29, 0, 59))).toMatchObject({
      date: '2026-03-29',
      minutes: 179,
    });
    expect(kyivMoment(Date.UTC(2026, 2, 29, 1, 0))).toMatchObject({ minutes: 240 });
    expect(kyivMoment(Date.UTC(2026, 9, 25, 0, 59))).toMatchObject({ minutes: 239 });
    expect(kyivMoment(Date.UTC(2026, 9, 25, 1, 0))).toMatchObject({ minutes: 180 });
  });
  it('takes the date and the weekday in Kyiv, not in UTC', () => {
    // 22:30 UTC on Tuesday is already Wednesday 00:30 in Kyiv.
    expect(kyivMoment(Date.UTC(2026, 11, 22, 22, 30))).toEqual({
      date: '2026-12-23',
      minutes: 30,
      weekday: 3,
    });
    expect(kyivMoment(Date.UTC(2026, 11, 27, 12, 0)).weekday).toBe(7);
  });
});

describe('week parity', () => {
  it('counts ISO weeks across the year boundary', () => {
    expect(isoWeek('2026-01-01')).toBe(1);
    expect(isoWeek('2026-12-23')).toBe(52);
    expect(isoWeek('2027-01-01')).toBe(53);
    expect(isoWeek('2027-01-04')).toBe(1);
  });
  it('odd week is the numerator, swap flips it', () => {
    expect(weekKindOf('2026-12-14', false)).toBe('odd'); // week 51
    expect(weekKindOf('2026-12-23', false)).toBe('even'); // week 52
    expect(weekKindOf('2026-12-23', true)).toBe('odd');
  });
  it('alternates without a break over a year of 53 ISO weeks (2026-W52, W53, 2027-W01, W02)', () => {
    const kinds = ['2026-12-21', '2026-12-28', '2027-01-04', '2027-01-11', '2027-01-18'].map((d) =>
      weekKindOf(d, false),
    );
    expect(kinds).toEqual(['even', 'odd', 'even', 'odd', 'even']);
    for (const d of ['2026-12-28', '2026-12-31', '2027-01-03'])
      expect(weekKindOf(d, false)).toBe('odd');
    for (const d of ['2027-01-04', '2027-01-10']) expect(weekKindOf(d, false)).toBe('even');
  });
  it('alternates over a long run and before the origin', () => {
    let day = '2024-01-01';
    let prev = weekKindOf(day, false);
    for (let i = 0; i < 200; i++) {
      day = addDays(day, 7);
      const k = weekKindOf(day, false);
      expect(k).not.toBe(prev);
      prev = k;
    }
  });
});

describe('dayEntries', () => {
  it('returns the lessons of the weekday sorted with the times of the bells', () => {
    const e = dayEntries(base(), 'g1', '2026-12-23');
    expect(e.map((x) => [x.number, x.subject, x.start, x.end])).toEqual([
      [1, 'Математика', '08:30', '09:15'],
      [2, 'Фізика', '09:25', '10:10'],
    ]);
  });
  it('knows nothing of other groups or other weekdays', () => {
    expect(dayEntries(base(), 'g2', '2026-12-23')).toEqual([]);
    expect(dayEntries(base(), 'g1', '2026-12-24')).toEqual([]);
  });
  it('picks numerator or denominator by the week', () => {
    const tt = base({
      lessons: [
        lesson({ week: 'odd', subject: 'Чисельник' }),
        lesson({ week: 'even', subject: 'Знаменник' }),
      ],
    });
    expect(dayEntries(tt, 'g1', '2026-12-23').map((x) => x.subject)).toEqual(['Знаменник']);
    expect(dayEntries(tt, 'g1', '2026-12-16').map((x) => x.subject)).toEqual(['Чисельник']);
    expect(
      dayEntries({ ...tt, swapParity: true }, 'g1', '2026-12-23').map((x) => x.subject),
    ).toEqual(['Чисельник']);
  });
  it('a lesson without a bell has no time', () => {
    const e = dayEntries(base({ bells: [] }), 'g1', '2026-12-23');
    expect(e[0]).toMatchObject({ start: null, end: null });
  });
  it('a substitution replaces the slot and is marked', () => {
    const tt = base({
      substitutions: [
        {
          groupId: 'g1',
          date: '2026-12-23',
          lessonNumber: 2,
          cancelled: false,
          subject: 'Хімія',
          teacher: 'Петренко',
          room: '32',
          note: 'Заміна вчителя',
        },
      ],
    });
    const e = dayEntries(tt, 'g1', '2026-12-23');
    expect(e.map((x) => [x.number, x.subject, x.status])).toEqual([
      [1, 'Математика', 'normal'],
      [2, 'Хімія', 'substituted'],
    ]);
    expect(dayEntries(tt, 'g1', '2026-12-16').map((x) => x.status)).toEqual(['normal', 'normal']);
  });
  it('a cancelled lesson keeps its name; a cancellation of an empty slot shows nothing', () => {
    const sub = (n: number) => ({
      groupId: 'g1',
      date: '2026-12-23',
      lessonNumber: n,
      cancelled: true,
      subject: '',
      teacher: '',
      room: '',
      note: '',
    });
    const e = dayEntries(base({ substitutions: [sub(2), sub(3)] }), 'g1', '2026-12-23');
    expect(e.map((x) => [x.number, x.subject, x.status])).toEqual([
      [1, 'Математика', 'normal'],
      [2, 'Фізика', 'cancelled'],
    ]);
  });
  it('a substitution can add a lesson to an empty slot', () => {
    const tt = base({
      substitutions: [
        {
          groupId: 'g1',
          date: '2026-12-23',
          lessonNumber: 3,
          cancelled: false,
          subject: 'Консультація',
          teacher: '',
          room: '5',
          note: '',
        },
      ],
    });
    expect(dayEntries(tt, 'g1', '2026-12-23').map((x) => x.subject)).toContain('Консультація');
  });
  it('a holiday removes every lesson of the day, ends are inclusive', () => {
    const tt = base({
      holidays: [{ dateFrom: '2026-12-22', dateTo: '2026-12-23', title: 'Свято' }],
    });
    expect(dayEntries(tt, 'g1', '2026-12-23')).toEqual([]);
    expect(holidayOn(tt, '2026-12-24')).toBeNull();
    expect(holidayOn(tt, '2026-12-22')?.title).toBe('Свято');
  });
  it('keeps long texts as they are', () => {
    const long = 'Д'.repeat(80);
    const e = dayEntries(base({ lessons: [lesson({ subject: long })] }), 'g1', '2026-12-23');
    expect(e[0]!.subject).toBe(long);
  });
});

describe('nowNext', () => {
  const entries = dayEntries(base(), 'g1', '2026-12-23');
  it('is none without timed lessons', () => {
    expect(nowNext([], 600).state).toBe('none');
    expect(nowNext(dayEntries(base({ bells: [] }), 'g1', '2026-12-23'), 600).state).toBe('none');
  });
  it('before the first lesson', () => {
    const r = nowNext(entries, 8 * 60);
    expect(r).toMatchObject({ state: 'before', minutesLeft: 30 });
    expect(r.next?.number).toBe(1);
  });
  it('the start minute is inside, the end minute is outside', () => {
    expect(nowNext(entries, 8 * 60 + 30).current?.number).toBe(1);
    expect(nowNext(entries, 9 * 60 + 14).current?.number).toBe(1);
    const brk = nowNext(entries, 9 * 60 + 15);
    expect(brk).toMatchObject({ state: 'break', current: null, minutesLeft: 10 });
    expect(brk.next?.number).toBe(2);
  });
  it('during the last lesson there is no next one; afterwards it is over', () => {
    const last = nowNext(entries, 9 * 60 + 30);
    expect(last).toMatchObject({ state: 'during', minutesLeft: 40, next: null });
    expect(nowNext(entries, 10 * 60 + 10).state).toBe('after');
    expect(nowNext(entries, 23 * 60 + 59).state).toBe('after');
    expect(nowNext(entries, 0).state).toBe('before');
  });
  it('skips cancelled lessons', () => {
    const tt = base({
      substitutions: [
        {
          groupId: 'g1',
          date: '2026-12-23',
          lessonNumber: 1,
          cancelled: true,
          subject: '',
          teacher: '',
          room: '',
          note: '',
        },
      ],
    });
    const e = dayEntries(tt, 'g1', '2026-12-23');
    const r = nowNext(e, 8 * 60 + 40);
    expect(r.current).toBeNull();
    expect(r.next?.number).toBe(2);
  });
  it('overlapping bells never produce two current lessons', () => {
    const tt = base({
      bells: [
        { number: 1, startTime: '08:30', endTime: '09:30' },
        { number: 2, startTime: '09:00', endTime: '10:00' },
      ],
    });
    const r = nowNext(dayEntries(tt, 'g1', '2026-12-23'), 9 * 60 + 10);
    expect(r.current?.number).toBe(1);
    expect(r.next?.number).toBeUndefined();
  });
});

describe('groupDay and nextLessonDate', () => {
  it('works on a fixed instant', () => {
    const r = groupDay(base(), 'g1', at('08:45'));
    expect(r.date).toBe('2026-12-23');
    expect(r.now.current?.subject).toBe('Математика');
    expect(r.now.next?.subject).toBe('Фізика');
  });
  it('a weekend day has no lessons and the next lesson day is Monday', () => {
    const tt = base({ lessons: [lesson({ weekday: 1 })] });
    const sat = groupDay(tt, 'g1', at('10:00', '2026-12-26'));
    expect(sat.entries).toEqual([]);
    expect(nextLessonDate(tt, 'g1', '2026-12-26')).toBe('2026-12-28');
    expect(nextLessonDate(base({ lessons: [] }), 'g1', '2026-12-26')).toBeNull();
  });
  it('adds days across month and year', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
  it('around the winter-summer change the school day follows Kyiv', () => {
    // Sunday 2026-03-29, 04:00 Kyiv summer time = 01:00 UTC.
    expect(groupDay(base(), 'g1', Date.UTC(2026, 2, 29, 1, 0)).date).toBe('2026-03-29');
  });
});

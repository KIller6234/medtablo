import { describe, expect, it } from 'vitest';
import {
  daysBetween,
  eduBellsInput,
  eduGroupInput,
  eduHolidayInput,
  eduLessonInput,
  eduSubstitutionInput,
  isoDate,
} from './schema.js';
import { demoLessons, DEMO_GROUPS } from './demo.js';
import { playerEduSchema, timetableOf } from './player.js';
import { dayEntries } from './derive.js';

describe('bodies', () => {
  it('trims, limits and refuses unknown keys and control characters', () => {
    expect(eduGroupInput.parse({ name: '  5-А ' }).name).toBe('5-А');
    expect(eduGroupInput.safeParse({ name: '' }).success).toBe(false);
    expect(eduGroupInput.safeParse({ name: 'x'.repeat(41) }).success).toBe(false);
    expect(eduGroupInput.safeParse({ name: 'a\u0007', evil: 1 }).success).toBe(false);
    expect(eduGroupInput.safeParse({ name: 'a', organizationId: 'x' }).success).toBe(false);
  });
  it('a lesson has defaults and bounded numbers', () => {
    const l = eduLessonInput.parse({ groupId: 'g', weekday: 1, lessonNumber: 1, subject: 'М' });
    expect(l).toMatchObject({ week: 'all', teacher: '', room: '' });
    for (const bad of [
      { weekday: 0 },
      { weekday: 8 },
      { lessonNumber: 15 },
      { lessonNumber: 1.5 },
    ]) {
      expect(
        eduLessonInput.safeParse({
          groupId: 'g',
          weekday: 1,
          lessonNumber: 1,
          subject: 'М',
          ...bad,
        }).success,
      ).toBe(false);
    }
    expect(
      eduLessonInput.safeParse({
        groupId: 'g',
        weekday: 1,
        lessonNumber: 1,
        subject: 'М',
        extra: { name: 'not x_' },
      }).success,
    ).toBe(false);
  });
  it('translations: no uk, no unknown field, valid language code', () => {
    const ok = { groupId: 'g', weekday: 1, lessonNumber: 1, subject: 'М' };
    expect(
      eduLessonInput.safeParse({ ...ok, translations: { en: { subject: 'Maths' } } }).success,
    ).toBe(true);
    expect(
      eduLessonInput.safeParse({ ...ok, translations: { uk: { subject: 'x' } } }).success,
    ).toBe(false);
    expect(eduLessonInput.safeParse({ ...ok, translations: { en: { room: 'x' } } }).success).toBe(
      false,
    );
    // `__proto__` as an own key never reaches the output.
    const parsed = eduLessonInput.parse({
      ...ok,
      translations: JSON.parse('{"__proto__":{"subject":"x"}}'),
    });
    expect(Object.hasOwn(parsed.translations ?? {}, '__proto__')).toBe(false);
  });
  it('bells: start before end, no repeated number, no overlap', () => {
    const b = (number: number, startTime: string, endTime: string) => ({
      number,
      startTime,
      endTime,
    });
    expect(
      eduBellsInput.safeParse({ bells: [b(1, '08:30', '09:15'), b(2, '09:25', '10:10')] }).success,
    ).toBe(true);
    expect(eduBellsInput.safeParse({ bells: [b(1, '09:15', '08:30')] }).success).toBe(false);
    expect(
      eduBellsInput.safeParse({ bells: [b(1, '08:30', '09:15'), b(1, '09:25', '10:10')] }).success,
    ).toBe(false);
    expect(
      eduBellsInput.safeParse({ bells: [b(1, '08:30', '09:30'), b(2, '09:00', '10:10')] }).success,
    ).toBe(false);
    expect(eduBellsInput.safeParse({ bells: [b(1, '8:30', '09:15')] }).success).toBe(false);
    expect(eduBellsInput.safeParse({ bells: [b(1, '24:00', '25:00')] }).success).toBe(false);
  });
  it('substitution needs a subject unless cancelled; dates are real', () => {
    const base = { groupId: 'g', date: '2026-12-23', lessonNumber: 2 };
    expect(eduSubstitutionInput.safeParse(base).success).toBe(false);
    expect(eduSubstitutionInput.safeParse({ ...base, cancelled: true }).success).toBe(true);
    expect(eduSubstitutionInput.safeParse({ ...base, subject: 'Х' }).success).toBe(true);
    expect(
      eduSubstitutionInput.safeParse({ ...base, date: '2026-02-30', subject: 'Х' }).success,
    ).toBe(false);
    expect(isoDate.safeParse('2026-13-01').success).toBe(false);
  });
  it('holiday: order and length', () => {
    const h = (dateFrom: string, dateTo: string) => ({ dateFrom, dateTo, title: 'К' });
    expect(eduHolidayInput.safeParse(h('2026-12-24', '2026-12-24')).success).toBe(true);
    expect(eduHolidayInput.safeParse(h('2026-12-25', '2026-12-24')).success).toBe(false);
    expect(eduHolidayInput.safeParse(h('2026-01-01', '2028-02-01')).success).toBe(false);
    expect(daysBetween('2026-12-31', '2027-01-01')).toBe(1);
  });
});

describe('demo school', () => {
  it('has realistic size and every group has lessons on weekdays', () => {
    const l = demoLessons();
    expect(l.length).toBeGreaterThanOrEqual(150);
    expect(new Set(l.map((x) => x.group))).toEqual(new Set(DEMO_GROUPS));
    expect(l.some((x) => x.week === 'odd')).toBe(true);
    expect(l.some((x) => x.week === 'even')).toBe(true);
  });
});

describe('player block', () => {
  it('parses and becomes a timetable keyed by the group index', () => {
    const edu = playerEduSchema.parse({
      own: 0,
      groups: [{ name: '5-А' }],
      bells: [{ n: 1, from: '08:30', to: '09:15' }],
      lessons: [{ g: 0, d: 3, n: 1, s: 'Математика', w: 2 }],
      subs: [],
      holidays: [],
    });
    expect(dayEntries(timetableOf(edu), '0', '2026-12-23')[0]).toMatchObject({
      subject: 'Математика',
      start: '08:30',
    });
    expect(dayEntries(timetableOf(edu), '0', '2026-12-16')).toEqual([]);
  });
  it('refuses a damaged block', () => {
    expect(playerEduSchema.safeParse({ own: 'x' }).success).toBe(false);
  });
});

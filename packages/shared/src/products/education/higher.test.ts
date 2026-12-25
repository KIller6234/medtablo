// The university mode of the product `education` (ADR 0056): a pair of several bells, the day grid, the compact
// state of a corpus, the Excel columns, the terms and the week parity at the borders of a year.
import { describe, expect, it } from 'vitest';
import { weekKindOf } from '../common/calendar.js';
import { fieldDefinitionSchema } from '../../fields/schema.js';
import {
  dayEntries,
  dayGrid,
  groupDay,
  nowNext,
  type Timetable,
  type TimetableLesson,
} from './derive.js';
import {
  lessonExcelTemplate,
  lessonExportMatrix,
  lessonSchemaWith,
  parseLessonMatrix,
} from './excel.js';
import { eduText } from './i18n.js';
import { playerEduSchema, timetableOf } from './player.js';
import {
  EDU_LIMITS,
  EDU_MODES,
  eduLessonInput,
  eduSettingsInput,
  lessonsOverlap,
} from './schema.js';

const bells = [
  { number: 1, startTime: '08:30', endTime: '09:50' },
  { number: 2, startTime: '10:10', endTime: '11:30' },
  { number: 3, startTime: '11:50', endTime: '13:10' },
  { number: 4, startTime: '13:30', endTime: '14:50' },
];
const lesson = (over: Partial<TimetableLesson> = {}): TimetableLesson => ({
  groupId: 'g1',
  weekday: 3,
  lessonNumber: 1,
  subject: 'Алгебра',
  teacher: 'Мельник',
  room: '101',
  week: 'all',
  ...over,
});
const tt = (over: Partial<Timetable> = {}): Timetable => ({
  bells,
  lessons: [lesson({ span: 2 }), lesson({ lessonNumber: 3, subject: 'Фізика' })],
  substitutions: [],
  holidays: [],
  swapParity: false,
  ...over,
});
// 2026-12-23 is a Wednesday (weekday 3). Kyiv is UTC+2 in winter.
const at = (hhmm: string) => Date.parse(`2026-12-23T${hhmm}:00+02:00`);

describe('a pair of several bells', () => {
  it('starts with the first bell and ends with the last one', () => {
    const [pair, single] = dayEntries(tt(), 'g1', '2026-12-23');
    expect(pair).toMatchObject({ number: 1, span: 2, start: '08:30', end: '11:30' });
    expect(single).toMatchObject({ number: 3, span: 1, start: '11:50', end: '13:10' });
  });
  it('is "now" through the break inside the pair', () => {
    const t = tt();
    expect(groupDay(t, 'g1', at('09:55')).now).toMatchObject({
      state: 'during',
      current: { number: 1 },
      minutesLeft: 95,
    });
    // The first bell ended at 09:50 and the second starts at 10:10: still the same pair.
    expect(groupDay(t, 'g1', at('11:29')).now.state).toBe('during');
    expect(groupDay(t, 'g1', at('11:30')).now).toMatchObject({ state: 'break', minutesLeft: 20 });
  });
  it('a pair whose last bell is missing has no end and is never "now"', () => {
    const t = tt({ bells: [bells[0]!, bells[2]!] });
    const [pair] = dayEntries(t, 'g1', '2026-12-23');
    expect(pair).toMatchObject({ start: '08:30', end: null });
    expect(nowNext(dayEntries(t, 'g1', '2026-12-23'), 9 * 60).current).toBeNull();
  });
  it('a substitution keeps the span of the pair it replaces or cancels', () => {
    const subs: Timetable['substitutions'] = [
      {
        groupId: 'g1',
        date: '2026-12-23',
        lessonNumber: 1,
        cancelled: false,
        subject: 'Геометрія',
        teacher: '',
        room: '7',
        note: '',
      },
    ];
    const [e] = dayEntries(tt({ substitutions: subs }), 'g1', '2026-12-23');
    expect(e).toMatchObject({ status: 'substituted', span: 2, end: '11:30' });
    const [c] = dayEntries(
      tt({ substitutions: [{ ...subs[0]!, cancelled: true, subject: '' }] }),
      'g1',
      '2026-12-23',
    );
    expect(c).toMatchObject({ status: 'cancelled', span: 2, subject: 'Алгебра' });
  });
  it('a substitution on the second bell of a pair is not a lesson of its own', () => {
    const inside = {
      groupId: 'g1',
      date: '2026-12-23',
      lessonNumber: 2,
      cancelled: false,
      subject: 'Геометрія',
      teacher: '',
      room: '',
      note: '',
    };
    for (const cancelled of [false, true]) {
      const entries = dayEntries(
        tt({ substitutions: [{ ...inside, cancelled }] }),
        'g1',
        '2026-12-23',
      );
      expect(entries.map((e) => [e.number, e.span, e.subject])).toEqual([
        [1, 2, 'Алгебра'],
        [3, 1, 'Фізика'],
      ]);
    }
  });
});

describe('a school file with pairs', () => {
  const two = [
    {
      group: '5-А',
      weekday: 1,
      lessonNumber: 1,
      span: 2,
      subject: 'Х',
      teacher: '',
      room: '',
      week: 'all' as const,
      extra: {},
    },
  ];
  it('is exported with the span when a pair of several bells exists, and read back as it was', () => {
    const m = lessonExportMatrix([], two, 'uk', 'school');
    expect(m[0]!.join('|')).toContain('Пар (дзвінків)');
    const back = parseLessonMatrix([], m, 'school');
    expect(back.errors).toEqual([]);
    expect(back.lessons[0]!.span).toBe(2);
  });
  it('keeps the plain columns when every lesson takes one bell', () => {
    const m = lessonExportMatrix([], [{ ...two[0]!, span: 1 }], 'uk', 'school');
    expect(m[0]!.join('|')).not.toContain('Пар (дзвінків)');
  });
  it('is checked for overlaps like a university file', () => {
    const m = lessonExportMatrix(
      [],
      [two[0]!, { ...two[0]!, lessonNumber: 2, span: 1, subject: 'У' }],
      'uk',
      'school',
    );
    const res = parseLessonMatrix([], m, 'school');
    expect(res.errors.map((e) => e.code)).toContain('lesson_overlap');
    expect(res.lessons).toEqual([]);
  });
});

describe('lessonsOverlap', () => {
  const l = (n: number, span = 1, week: 'all' | 'odd' | 'even' = 'all', weekday = 1) => ({
    weekday,
    lessonNumber: n,
    span,
    week,
  });
  it('the same bells are subgroups, not a conflict', () => {
    expect(lessonsOverlap(l(1, 2), l(1, 2))).toBe(false);
    expect(lessonsOverlap(l(1), l(1))).toBe(false);
  });
  it('a partial intersection is a conflict', () => {
    expect(lessonsOverlap(l(1, 2), l(2))).toBe(true);
    expect(lessonsOverlap(l(1, 2), l(2, 2))).toBe(true);
    expect(lessonsOverlap(l(1, 3), l(1, 2))).toBe(true);
  });
  it('neighbours, other days and the two halves of a fortnight never conflict', () => {
    expect(lessonsOverlap(l(1, 2), l(3))).toBe(false);
    expect(lessonsOverlap(l(1, 2), l(2, 1, 'all', 2))).toBe(false);
    expect(lessonsOverlap(l(1, 2, 'odd'), l(2, 1, 'even'))).toBe(false);
    expect(lessonsOverlap(l(1, 2, 'odd'), l(2, 1, 'all'))).toBe(true);
  });
});

describe('bodies of the university', () => {
  const base = { groupId: 'g', weekday: 1, lessonNumber: 1, subject: 'М' };
  it('span is 1 by default and within 1..4', () => {
    expect(eduLessonInput.parse(base).span).toBe(1);
    expect(eduLessonInput.parse({ ...base, span: 4 }).span).toBe(4);
    for (const span of [0, 5, 1.5, -1]) {
      expect(eduLessonInput.safeParse({ ...base, span }).success).toBe(false);
    }
  });
  it('a pair may not run past the last bell', () => {
    expect(
      eduLessonInput.safeParse({ ...base, lessonNumber: EDU_LIMITS.bells, span: 2 }).success,
    ).toBe(false);
    expect(
      eduLessonInput.safeParse({ ...base, lessonNumber: EDU_LIMITS.bells - 1, span: 2 }).success,
    ).toBe(true);
  });
  it('settings take the parity, the mode and its confirmation, and something at least', () => {
    expect(EDU_MODES).toEqual(['school', 'higher']);
    expect(eduSettingsInput.parse({ swapParity: true })).toEqual({ swapParity: true });
    expect(eduSettingsInput.parse({ mode: 'higher', confirmMode: true }).mode).toBe('higher');
    expect(eduSettingsInput.safeParse({}).success).toBe(false);
    expect(eduSettingsInput.safeParse({ mode: 'college' }).success).toBe(false);
    expect(eduSettingsInput.safeParse({ mode: 'higher', extra: 1 }).success).toBe(false);
  });
});

describe('dayGrid', () => {
  const t = tt({
    lessons: [
      lesson({ span: 2 }),
      lesson({ lessonNumber: 3, subject: 'Фізика' }),
      lesson({ lessonNumber: 3, subject: 'Фізика (п/г 2)', room: '5' }),
      lesson({ groupId: 'g2', lessonNumber: 2, subject: 'Хімія' }),
      lesson({ groupId: 'g2', weekday: 4, lessonNumber: 1 }),
    ],
  });
  it('lists the bell numbers of the day and one cell per pair', () => {
    const g = dayGrid(t, ['g1', 'g2'], '2026-12-23');
    expect(g.columns).toEqual([1, 2, 3]);
    expect(g.rows[0]!.cells.map((c) => [c.start, c.span, c.entries.length])).toEqual([
      [1, 2, 1],
      [3, 1, 2],
    ]);
    expect(g.rows[1]!.cells.map((c) => [c.start, c.span])).toEqual([[2, 1]]);
  });
  it('drops a pair that starts inside an earlier pair (never two cells on one bell)', () => {
    const bad = tt({ lessons: [lesson({ span: 2 }), lesson({ lessonNumber: 2, subject: 'X' })] });
    const g = dayGrid(bad, ['g1'], '2026-12-23');
    expect(g.rows[0]!.cells).toHaveLength(1);
  });
  it('an empty day has no columns and a group without lessons has an empty row', () => {
    const g = dayGrid(t, ['g1', 'nobody'], '2026-12-27');
    expect(g.columns).toEqual([]);
    expect(g.rows.map((r) => r.cells.length)).toEqual([0, 0]);
  });
});

describe('the compact state of a university', () => {
  const edu = {
    own: null,
    mode: 'higher' as const,
    corps: [
      { name: 'Корпус 1', b: [{ n: 1, from: '08:30', to: '09:50' }] },
      { name: 'Корпус 2', b: [{ n: 1, from: '09:00', to: '10:20' }] },
    ],
    groups: [
      { name: 'КН-11', c: 0 },
      { name: 'ФІ-21', c: 1 },
    ],
    bells: [],
    lessons: [
      { g: 0, d: 3, n: 1, s: 'А', k: 2 },
      { g: 1, d: 3, n: 1, s: 'Б' },
    ],
    subs: [],
    holidays: [
      { from: '2026-12-23', to: '2026-12-23', title: 'Корпус 2 закритий', c: 1 },
      { from: '2026-12-25', to: '2026-12-25', title: 'Спільний' },
    ],
  };
  it('refuses a corpus index past the last corpus (groups and holidays)', () => {
    const past = EDU_LIMITS.corps;
    expect(() => playerEduSchema.parse({ ...edu, groups: [{ name: 'КН-11', c: past }] })).toThrow();
    expect(() =>
      playerEduSchema.parse({
        ...edu,
        holidays: [{ from: '2026-12-23', to: '2026-12-23', title: 'Х', c: past }],
      }),
    ).toThrow();
    expect(() =>
      playerEduSchema.parse({ ...edu, groups: [{ name: 'КН-11', c: past - 1 }] }),
    ).not.toThrow();
  });
  it('is accepted, and the timetable of a corpus has its own bells, groups and holidays', () => {
    const parsed = playerEduSchema.parse(edu);
    const first = timetableOf(parsed, 0);
    expect(first.bells).toEqual([{ number: 1, startTime: '08:30', endTime: '09:50' }]);
    expect(first.lessons.map((l) => [l.groupId, l.span])).toEqual([['0', 2]]);
    expect(first.holidays.map((h) => h.title)).toEqual(['Спільний']);
    const second = timetableOf(parsed, 1);
    expect(second.lessons.map((l) => l.groupId)).toEqual(['1']);
    expect(second.holidays).toHaveLength(2);
  });
  it('without a corpus everything is taken as it is (a school or a single corpus)', () => {
    const school = playerEduSchema.parse({ ...edu, mode: undefined, corps: undefined });
    expect(timetableOf(school).lessons).toHaveLength(2);
  });
  it('refuses a span out of range, a long list of corpuses and a malformed cut flag', () => {
    expect(
      playerEduSchema.safeParse({ ...edu, lessons: [{ g: 0, d: 3, n: 1, s: 'А', k: 5 }] }).success,
    ).toBe(false);
    expect(
      playerEduSchema.safeParse({
        ...edu,
        corps: Array.from({ length: EDU_LIMITS.corps + 1 }, () => ({ name: 'K' })),
      }).success,
    ).toBe(false);
    expect(playerEduSchema.safeParse({ ...edu, cut: false }).success).toBe(false);
    expect(playerEduSchema.safeParse({ ...edu, cut: true }).success).toBe(true);
  });
});

describe('Excel of the university', () => {
  const custom = [
    fieldDefinitionSchema.parse({
      key: 'x_c',
      type: 'text',
      label: { uk: 'Коментар', en: 'Comment' },
      maxLength: 20,
    }),
  ];
  it('the school file is the same seven columns; the university adds the span and the corpus', () => {
    expect(lessonSchemaWith([], 'school').fields).toHaveLength(7);
    const keys = lessonSchemaWith(custom, 'higher').fields.map((f) => f.key);
    expect(keys).toEqual([
      'group',
      'weekday',
      'lesson',
      'span',
      'subject',
      'teacher',
      'room',
      'week',
      'corpus',
      'x_c',
    ]);
    expect(lessonExcelTemplate([], 'uk', 'higher').data[0]).toContain('Корпус');
    expect(lessonExcelTemplate([], 'uk', 'higher').data[0]!.join('|')).toContain(
      'Номер пари (перший дзвінок)',
    );
    expect(lessonExcelTemplate([], 'en', 'higher').data[0]).toContain('Building');
  });
  const HEAD = [
    'Група / клас',
    'День тижня',
    'Номер пари (перший дзвінок)',
    'Предмет',
    'Пар (дзвінків)',
    'Корпус',
  ];
  it('reads the span and the corpus; empty cells mean one bell and the active corpus', () => {
    const r = parseLessonMatrix(
      [],
      [HEAD, ['КН-11', 'Середа', 1, 'Алгебра', 2, 'Корпус 1'], ['КН-11', '3', 3, 'Фізика', '', '']],
      'higher',
    );
    expect(r.errors).toEqual([]);
    expect(r.lessons.map((l) => [l.span, l.corpus])).toEqual([
      [2, 'Корпус 1'],
      [1, ''],
    ]);
  });
  it('rejects a span out of 1..4, a pair past the last bell and an overlap in the file', () => {
    const bad = parseLessonMatrix(
      [],
      [
        HEAD,
        ['КН-11', '1', 1, 'А', 5, ''],
        ['КН-11', '1', 14, 'Б', 2, ''],
        ['КН-11', '2', 1, 'В', 2, ''],
        ['КН-11', '2', 2, 'Г', 1, ''],
      ],
      'higher',
    );
    expect(bad.lessons).toEqual([]);
    expect(bad.errors.map((e) => [e.row, e.code])).toEqual([
      [2, 'out_of_range'],
      [3, 'span_range'],
      [5, 'lesson_overlap'],
    ]);
  });
  it('the school mode ignores a span column (an unknown one) and exports no extra columns', () => {
    const r = parseLessonMatrix(
      [],
      [
        ['Група / клас', 'День тижня', 'Номер уроку', 'Предмет', 'Пар'],
        ['5-А', '1', 1, 'М', 3],
      ],
      'school',
    );
    expect(r.lessons[0]).toMatchObject({ span: 1, corpus: '' });
    const m = lessonExportMatrix(
      [],
      [
        {
          group: '5-А',
          weekday: 1,
          lessonNumber: 1,
          subject: 'М',
          teacher: '',
          room: '',
          week: 'all',
          extra: {},
        },
      ],
      'uk',
    );
    expect(m[0]).toHaveLength(7);
  });
  it('exports the span and the corpus of the university and keeps formulas harmless', () => {
    const m = lessonExportMatrix(
      [],
      [
        {
          group: '=cmd',
          weekday: 3,
          lessonNumber: 1,
          span: 2,
          subject: '+x',
          teacher: '',
          room: '',
          week: 'odd',
          extra: {},
        },
      ],
      'uk',
      'higher',
      '@Корпус',
    );
    const head = m[0]!;
    const row = m[1]!;
    expect(row[head.indexOf('Пар (дзвінків)')]).toBe('2');
    expect(row[head.indexOf('Корпус')]).toBe("'@Корпус");
    expect(row[0]).toBe("'=cmd");
  });
});

describe('terms', () => {
  it('the university speaks of pairs, in Ukrainian and in English; other languages fall back', () => {
    expect(eduText('uk', 'noLessons', undefined, 'school')).toBe('Сьогодні занять немає');
    expect(eduText('uk', 'noLessons', undefined, 'higher')).toBe('Сьогодні пар немає');
    expect(eduText('en', 'noLessons', undefined, 'higher')).toBe('No classes today');
    expect(eduText('de', 'lesson', undefined, 'higher')).toBe('пара');
    expect(eduText('uk', 'corpus')).toBe('Корпус');
    expect(eduText('en', 'allCorps')).toBe('All buildings');
    expect(eduText('uk', 'minutesLeft', 5, 'higher')).toBe('до кінця 5 хв');
  });
});

describe('week parity at the borders of a year', () => {
  const kinds = (dates: string[]) => dates.map((d) => weekKindOf(d, false));
  it('alternates without a break over a year with 53 ISO weeks (2026-W53 and 2027-W01)', () => {
    // 2026-12-28 is Monday of ISO week 53 of 2026; 2027-01-04 is Monday of ISO week 1 of 2027.
    const k = kinds(['2026-12-21', '2026-12-28', '2027-01-04', '2027-01-11']);
    expect(k[0]).not.toBe(k[1]);
    expect(k[1]).not.toBe(k[2]);
    expect(k[2]).not.toBe(k[3]);
  });
  it('alternates over a year of 52 weeks and over a leap year, in both directions', () => {
    const k = kinds(['2027-12-20', '2027-12-27', '2028-01-03', '2028-02-28', '2028-03-06']);
    for (let i = 1; i < k.length; i++) {
      if (i < 3) expect(k[i]).not.toBe(k[i - 1]);
    }
    // The flag turns every week over.
    expect(weekKindOf('2026-12-23', true)).not.toBe(weekKindOf('2026-12-23', false));
    // Before the origin the count keeps alternating.
    expect(weekKindOf('2025-12-22', false)).not.toBe(weekKindOf('2025-12-29', false));
    expect(weekKindOf('2025-12-15', false)).toBe(weekKindOf('2025-12-29', false));
  });
  it('a school day: every day of one week has the same kind', () => {
    const week = [
      '2026-12-21',
      '2026-12-22',
      '2026-12-23',
      '2026-12-24',
      '2026-12-25',
      '2026-12-26',
      '2026-12-27',
    ];
    expect(new Set(kinds(week)).size).toBe(1);
  });
});

describe('the demo university', () => {
  it('is a valid timetable: pairs fit the bells and never cut into each other', async () => {
    const { demoHigherLessons, DEMO_HIGHER_BELLS, DEMO_HIGHER_GROUPS } = await import('./demo.js');
    const lessons = demoHigherLessons();
    expect(lessons.length).toBeGreaterThan(20);
    expect(DEMO_HIGHER_GROUPS.map((g) => g.corp)).toContain(1);
    const nums = new Set(DEMO_HIGHER_BELLS.map((b) => b.number));
    for (const l of lessons) {
      expect((nums as Set<number>).has(l.lessonNumber + l.span - 1)).toBe(true);
      for (const o of lessons) {
        if (o !== l && o.group === l.group) {
          expect(lessonsOverlap({ ...o }, { ...l })).toBe(false);
        }
      }
    }
  });
});

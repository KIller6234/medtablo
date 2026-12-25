// @vitest-environment jsdom
// The university board (ADR 0056): a pair of several bells, the day grid under the title of its corpus, the
// words of a university, status in words, no cut text.
import { type PlayerState } from '@medtablo/shared';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, makeI18n } from '../i18n.js';
import EduBoard from './EduBoard.js';

// Wednesday 2026-12-23, Kyiv is UTC+2 in winter.
const at = (hhmm: string, date = '2026-12-23') => new Date(`${date}T${hhmm}:00+02:00`);
const BELLS = [
  { n: 1, from: '08:30', to: '09:15' },
  { n: 2, from: '09:20', to: '10:05' },
  { n: 3, from: '10:25', to: '11:10' },
  { n: 4, from: '11:15', to: '12:00' },
];
type Json = Record<string, unknown>;
const higher = (over: Json = {}): Json => ({
  own: null,
  mode: 'higher',
  all: true,
  corps: [
    { name: 'Головний', b: BELLS },
    { name: 'Корпус 2', b: BELLS.map((b) => ({ ...b, from: b.from.replace('08:30', '09:00') })) },
  ],
  groups: [
    { name: 'КН-11', c: 0 },
    { name: 'КН-21', c: 0 },
    { name: 'ФІ-12', c: 1 },
  ],
  bells: [],
  lessons: [
    { g: 0, d: 3, n: 1, k: 2, s: 'Алгебра', t: 'Мельник О. І.', r: 'А-101' },
    { g: 0, d: 3, n: 3, k: 2, s: 'Фізика', r: 'А-215' },
    { g: 1, d: 3, n: 3, s: 'Хімія' },
    { g: 2, d: 3, n: 1, k: 2, s: 'Економіка', r: 'Е-21' },
  ],
  subs: [],
  holidays: [],
  ...over,
});
const state = (e: unknown, over: Partial<PlayerState> = {}): PlayerState => ({
  serverTime: '2026-12-23T06:00:00.000Z',
  organization: { name: 'Університет', subtitle: '', logoUrl: null },
  floor: null,
  look: { theme: 'blue', largeText: false },
  doctors: [],
  languages: [],
  langRotation: { langs: ['uk'], seconds: 15 },
  edu: e,
  ...over,
});
const mount = (s: PlayerState, lang = 'uk') =>
  render(
    <I18nProvider value={makeI18n(lang)}>
      <EduBoard state={s} now={() => new Date()} />
    </I18nProvider>,
  );
const corpTitle = () => grid().querySelector('th.edu-corp')?.textContent ?? null;
const grid = () => screen.getByTestId('edu-grid');
const rows = () => [...grid().querySelectorAll('tbody tr')];

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'],
  });
  vi.setSystemTime(at('08:45'));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('the day grid', () => {
  it('draws a row per group and a cell per pair that spans its two bells', () => {
    mount(state(higher()));
    // Page one is the first corpus alone: its title is in the head of the table.
    expect(corpTitle()).toBe('Корпус: Головний');
    expect(rows()).toHaveLength(2);
    const first = rows()[0]!;
    expect(first.querySelector('th')!.textContent).toBe('КН-11');
    const pair = first.querySelector('td')!;
    expect(pair.getAttribute('colspan')).toBe('2');
    expect(pair.textContent).toContain('Алгебра');
    expect(pair.textContent).toContain('08:30–10:05');
    expect(pair.textContent).toContain('ауд. А-101');
    // A bell column shows its number and its start time.
    const heads = [...grid().querySelectorAll('thead th.edu-gcol')].map((h) => h.textContent);
    expect(heads).toEqual(['пара 108:30', 'пара 209:20', 'пара 310:25', 'пара 411:15']);
  });

  it('marks the pair that is going on with a word, a marker and aria-current', () => {
    // A long page time keeps the first corpus on the screen while the clock moves.
    mount(state(higher(), { boardView: { pageSeconds: 600 } as PlayerState['boardView'] }));
    const live = grid().querySelector('td.is-now')!;
    expect(live.textContent).toContain('Зараз');
    expect(live.textContent).toContain('Алгебра');
    expect(live.getAttribute('aria-current')).toBe('true');
    // The break between the two bells is inside the pair: it stays "now".
    act(() => void vi.setSystemTime(at('09:17')));
    act(() => void vi.advanceTimersByTime(10_000));
    expect(grid().querySelector('td.is-now')!.textContent).toContain('Алгебра');
    // The break between two pairs is no pair.
    act(() => void vi.setSystemTime(at('10:15')));
    act(() => void vi.advanceTimersByTime(10_000));
    expect(grid().querySelector('td.is-now')).toBeNull();
  });

  it('a free bell is a dash with a spoken word, never an empty cell', () => {
    mount(state(higher()));
    const empties = grid().querySelectorAll('td.edu-gempty');
    expect(empties.length).toBeGreaterThan(0);
    for (const td of empties) {
      expect(td.querySelector('[aria-hidden="true"]')!.textContent).toBe('—');
      expect(td.querySelector('.sr-only')!.textContent).toBe('Сьогодні пар немає');
    }
  });

  it('turns pages by itself: one corpus per page, with its own title and its own bells', () => {
    mount(state(higher()));
    act(() => void vi.advanceTimersByTime(10_000));
    expect(corpTitle()).toBe('Корпус: Корпус 2');
    expect(corpTitle()).not.toBe('Корпус: Головний');
    expect(rows()).toHaveLength(1);
    expect(rows()[0]!.textContent).toContain('ФІ-12');
    // Corpus 2 starts its day at 09:00.
    expect(rows()[0]!.textContent).toContain('09:00–10:05');
    expect(grid().querySelector('caption')!.textContent).toContain('Усі групи');
    act(() => void vi.advanceTimersByTime(10_000));
    expect(corpTitle()).toBe('Корпус: Головний');
  });

  it('a corpus of its own screen (one corpus, no all-corpuses flag) shows its name too', () => {
    mount(
      state(
        higher({
          all: undefined,
          corps: [{ name: 'Корпус 2' }],
          groups: [{ name: 'ФІ-12', c: 0 }],
          bells: BELLS,
          lessons: [{ g: 0, d: 3, n: 1, k: 2, s: 'Економіка' }],
        }),
      ),
    );
    expect(corpTitle()).toBe('Корпус: Корпус 2');
    expect(grid().querySelector('caption')!.textContent).toContain('Усі групи');
    expect(rows()[0]!.textContent).toContain('Економіка');
  });

  it('a holiday of one corpus leaves the other one alone', () => {
    mount(
      state(
        higher({
          holidays: [{ from: '2026-12-23', to: '2026-12-23', title: 'Корпус закритий', c: 1 }],
        }),
      ),
    );
    expect(rows()[0]!.textContent).toContain('Алгебра');
    act(() => void vi.advanceTimersByTime(10_000));
    // The closed corpus has no lessons in its grid today, and says so instead of an empty table.
    expect(grid().textContent).not.toContain('Економіка');
    expect(grid().textContent).toContain('Сьогодні пар немає');
  });

  it('shows a substitution and a cancelled pair with a word and keeps the span', () => {
    mount(
      state(
        higher({
          subs: [
            { g: 0, date: '2026-12-23', n: 1, s: 'Геометрія', r: 'А-7' },
            { g: 0, date: '2026-12-23', n: 3, x: true },
          ],
        }),
      ),
    );
    const first = rows()[0]!;
    const [a, b] = [...first.querySelectorAll('td')];
    expect(a!.getAttribute('colspan')).toBe('2');
    expect(a!.textContent).toContain('Геометрія');
    expect(a!.textContent).toContain('Заміна');
    expect(b!.textContent).toContain('Скасовано');
    expect(b!.querySelector('.is-cancelled')).not.toBeNull();
  });

  it('long names and a long list stay whole: nothing is cut, the rest goes to the next page', () => {
    const groups = Array.from({ length: 30 }, (_, i) => ({
      name: `Дуже-довга-назва-групи-${i}`,
      c: 0,
    }));
    const lessons = groups.map((_, g) => ({
      g,
      d: 3,
      n: 1,
      k: 2,
      s: 'Дуже довга назва навчальної дисципліни з багатьох слів, що переноситься',
    }));
    mount(state(higher({ corps: [{ name: 'Головний', b: BELLS }], groups, lessons })));
    expect(rows()).toHaveLength(8);
    expect(screen.getByText(/Сторінка 1 з 4/)).toBeTruthy();
  });
});

describe('a group screen of a university', () => {
  const own = (over: Json = {}) =>
    higher({
      own: 0,
      all: undefined,
      corps: [{ name: 'Головний' }],
      groups: [{ name: 'КН-11', c: 0 }],
      bells: BELLS,
      lessons: [
        { g: 0, d: 3, n: 1, k: 2, s: 'Алгебра', t: 'Мельник О. І.', r: 'А-101' },
        { g: 0, d: 3, n: 3, k: 2, s: 'Фізика' },
        { g: 0, d: 4, n: 1, s: 'Хімія' },
      ],
      ...over,
    });

  it('shows the whole pair: its time, its bells and the room', () => {
    mount(state(own()));
    const now = screen.getByTestId('edu-now');
    expect(within(now).getByText('Алгебра')).toBeTruthy();
    expect(within(now).getByText('08:30–10:05')).toBeTruthy();
    expect(within(now).getByText('до кінця 80 хв')).toBeTruthy();
    const items = screen.getByTestId('edu-list').querySelectorAll('li');
    // The second pair reads "3–4", the first one is "now".
    expect(items[1]!.textContent).toContain('3–4');
    expect(items[1]!.textContent).toContain('10:25–12:00');
  });

  it('speaks of pairs, in Ukrainian and in English', () => {
    mount(state(own({ lessons: [] })));
    expect(screen.getAllByText('Сьогодні пар немає').length).toBeGreaterThan(0);
    cleanup();
    mount(state(own({ lessons: [] })), 'en');
    expect(screen.getAllByText('No classes today').length).toBeGreaterThan(0);
  });

  it('a school keeps its own words', () => {
    mount(state(own({ lessons: [], mode: undefined, corps: undefined })));
    expect(screen.getAllByText('Сьогодні занять немає').length).toBeGreaterThan(0);
  });
});

describe('a cut timetable', () => {
  it('says so on an all-groups board, once, as a status', () => {
    mount(state(higher({ cut: true })));
    expect(screen.getByRole('status').textContent).toBe('Розклад показано не повністю');
  });
});

describe('after the review (ADR 0056)', () => {
  it('free bells next to each other are one cell with one spoken text', () => {
    mount(state(higher()));
    const row = rows().find((r) => r.textContent?.includes('КН-21'))!;
    const free = row.querySelectorAll('td.edu-gempty');
    // КН-21 has one pair at the bell 3: bells 1-2 are one free cell, bell 4 another.
    expect([...free].map((c) => c.getAttribute('colspan'))).toEqual(['2', '1']);
    expect(row.querySelectorAll('td.edu-gempty .sr-only')).toHaveLength(2);
  });

  it('the corpus title names its language, and the measured copy carries the longest title', () => {
    const long = 'Навчально-науковий інститут інформаційних технологій і кібербезпеки імені Героїв';
    mount(
      state(
        higher({
          corps: [
            { name: 'Головний', b: BELLS },
            { name: long, b: BELLS },
          ],
        }),
      ),
    );
    expect(grid().querySelector('th.edu-corp span')?.getAttribute('lang')).toBe('uk');
    const copy = document.querySelector('.sector-measure th.edu-corp');
    expect(copy?.textContent).toContain(long);
  });

  it('the measured copy has no live badge of the clock, only the reserved one (aria-hidden)', () => {
    mount(state(higher()));
    const copy = document.querySelector('.sector-measure')!;
    expect(copy.querySelectorAll('[aria-current]')).toHaveLength(0);
    for (const b of copy.querySelectorAll('.edu-now-badge')) {
      expect(b.getAttribute('aria-hidden')).toBe('true');
    }
  });

  it('a board of a sector does not wear the subtitle or the cross of a clinic', () => {
    mount(
      state(higher(), {
        organization: { name: 'Університет', subtitle: 'Розклад прийому лікарів', logoUrl: null },
      }),
    );
    expect(screen.queryByText(/прийому лікарів/)).toBeNull();
    expect(document.querySelector('.cross, svg.cross')).toBeNull();
  });

  it('a large set (200 groups, 14 bells) is drawn once for measuring and stays within the node budget', () => {
    const many = Array.from({ length: 200 }, (_, i) => ({ name: `Г-${i}`, c: 0 }));
    const bells = Array.from({ length: 14 }, (_, i) => ({
      n: i + 1,
      from: `${String(8 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`,
      to: `${String(8 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '59' : '29'}`,
    }));
    const lessons = many.flatMap((_, g) =>
      [1, 3, 5, 7].map((n) => ({ g, d: 3, n, s: `П${g}-${n}` })),
    );
    mount(state(higher({ corps: [{ name: 'Головний', b: bells }], groups: many, lessons })));
    expect(document.querySelectorAll('.sector-measure td').length).toBeLessThanOrEqual(3000);
    expect(rows().length).toBeLessThan(40);
  });
});

describe('the number of the pair for a screen reader', () => {
  it('a pair of two bells is spoken as "пара 1–2", one bell as "пара 3"', () => {
    mount(state(higher()));
    const first = rows()[0]!;
    expect(first.querySelector('td .sr-only')!.textContent).toBe('пара 1–2, ');
    const second = rows()[1]!;
    expect(second.querySelector('td:not(.edu-gempty) .sr-only')!.textContent).toBe('пара 3, ');
  });
  it('in English it is "class 1–2"', () => {
    mount(state(higher()), 'en');
    expect(rows()[0]!.querySelector('td .sr-only')!.textContent).toBe('class 1–2, ');
  });
});

describe('many bells with long words', () => {
  const bells = Array.from({ length: 12 }, (_, i) => ({
    n: i + 1,
    from: `${String(8 + i).padStart(2, '0')}:00`,
    to: `${String(8 + i).padStart(2, '0')}:45`,
  }));
  const crowded = (word: string): Json => ({
    own: null,
    mode: 'higher',
    groups: [{ name: 'КН-11' }],
    bells,
    lessons: bells.map((b) => ({ g: 0, d: 3, n: b.n, s: `${word} ${b.n}` })),
    subs: [],
    holidays: [],
  });
  const heads = () => [...grid().querySelectorAll('thead th.edu-gcol')].map((h) => h.textContent);

  it('shows the bells in parts, so a long word is not broken into pieces', () => {
    mount(state(crowded('Електромагнетизм'), { boardView: { pageSeconds: 10 } as never }));
    expect(heads().length).toBeLessThan(12);
    expect(heads()[0]).toMatch(/^пара 1/);
    expect(screen.getByText('Сторінка 1 з 2')).toBeTruthy();
    // The second page goes on with the next bells; nothing is lost between the parts.
    act(() => void vi.advanceTimersByTime(10_000));
    expect(heads()[0]).not.toMatch(/^пара 1/);
    expect(screen.getByText('Сторінка 2 з 2')).toBeTruthy();
  });

  it('keeps all the bells on one page when the words are short', () => {
    mount(state(crowded('Фізика')));
    expect(heads()).toHaveLength(12);
    expect(screen.queryByText(/Сторінка/)).toBeNull();
  });
});

describe('a row taller than the page (measured layout)', () => {
  const rectOf = HTMLElement.prototype.getBoundingClientRect;
  const heightOf = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
  afterEach(() => {
    HTMLElement.prototype.getBoundingClientRect = rectOf;
    if (heightOf) Object.defineProperty(HTMLElement.prototype, 'clientHeight', heightOf);
  });

  it('stops narrowing when pairs of two bells keep the parts as wide as they are', () => {
    // Every row is 500 px high in a 300 px page, whatever the width: nothing can ever make it fit.
    HTMLElement.prototype.getBoundingClientRect = () =>
      ({ height: 500, width: 100, top: 0, left: 0, right: 100, bottom: 500 }) as DOMRect;
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get: () => 300,
    });
    const bells = Array.from({ length: 12 }, (_, i) => ({
      n: i + 1,
      from: `${String(8 + i).padStart(2, '0')}:00`,
      to: `${String(8 + i).padStart(2, '0')}:45`,
    }));
    const data: Json = {
      own: null,
      mode: 'higher',
      groups: [{ name: 'КН-11' }],
      bells,
      lessons: [1, 3, 5, 7, 9, 11].map((n) => ({ g: 0, d: 3, n, k: 2, s: `Фізика ${n}` })),
      subs: [],
      holidays: [],
    };
    // Before the fix this threw "Maximum update depth exceeded".
    expect(() => mount(state(data))).not.toThrow();
    expect(grid().querySelectorAll('thead th.edu-gcol').length).toBeGreaterThan(0);
  });
});

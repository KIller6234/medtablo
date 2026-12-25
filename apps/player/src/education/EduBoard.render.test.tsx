// @vitest-environment jsdom
import { NO_ALERT, type PlayerState } from '@medtablo/shared';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App.js';
import { I18nProvider, makeI18n } from '../i18n.js';
import type { PlayerSession, SessionSnapshot } from '../session/session.js';
import EduBoard from './EduBoard.js';

// Wednesday 2026-12-23. Kyiv is UTC+2 in winter: 08:45 in Kyiv is 06:45Z.
const at = (hhmm: string, date = '2026-12-23') => new Date(`${date}T${hhmm}:00+02:00`);
const BELLS = [
  { n: 1, from: '08:30', to: '09:15' },
  { n: 2, from: '09:25', to: '10:10' },
  { n: 3, from: '10:20', to: '11:05' },
];
type Edu = {
  own: number | null;
  groups: { name: string; tr?: Record<string, Record<string, string>> }[];
  bells: typeof BELLS;
  lessons: Record<string, unknown>[];
  subs: Record<string, unknown>[];
  holidays: Record<string, unknown>[];
  swap?: true;
};
const edu = (over: Partial<Edu> = {}): Edu => ({
  own: 0,
  groups: [{ name: '5-А' }],
  bells: BELLS,
  lessons: [
    { g: 0, d: 3, n: 1, s: 'Математика', t: 'Іваненко І. І.', r: '12' },
    { g: 0, d: 3, n: 2, s: 'Фізика', t: 'Петренко П. П.', r: '31' },
    { g: 0, d: 3, n: 3, s: 'Історія', r: '18' },
    { g: 0, d: 4, n: 1, s: 'Хімія' },
  ],
  subs: [],
  holidays: [],
  ...over,
});
const state = (e: unknown, over: Partial<PlayerState> = {}): PlayerState => ({
  serverTime: '2026-12-23T06:00:00.000Z',
  organization: { name: 'Гімназія №5', subtitle: '', logoUrl: null },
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
const setTime = (d: Date) => act(() => void vi.setSystemTime(d));
const card = (kind: 'now' | 'next') => screen.getByTestId(`edu-${kind}`);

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

describe('a group screen', () => {
  it('shows the current and the next lesson with the time left', () => {
    mount(state(edu()));
    expect(within(card('now')).getByText('Математика')).toBeTruthy();
    expect(within(card('now')).getByText('08:30–09:15')).toBeTruthy();
    expect(within(card('now')).getByText('ауд. 12')).toBeTruthy();
    expect(within(card('now')).getByText('до кінця 30 хв')).toBeTruthy();
    expect(within(card('next')).getByText('Фізика')).toBeTruthy();
    expect(screen.getByText(/5-А/)).toBeTruthy();
    const items = screen.getByTestId('edu-list').querySelectorAll('li');
    expect(items).toHaveLength(3);
    expect(items[0]!.className).toContain('is-now');
    // "Now" is not only a colour: a word, a marker and aria-current.
    expect(items[0]!.getAttribute('aria-current')).toBe('true');
    expect(within(items[0] as HTMLElement).getByText('Зараз')).toBeTruthy();
    expect(items[1]!.getAttribute('aria-current')).toBeNull();
  });

  it('moves on with the clock: break, next lesson, end of the day', () => {
    mount(state(edu()));
    setTime(at('09:20'));
    act(() => void vi.advanceTimersByTime(10_000));
    expect(within(card('now')).getByText('Перерва')).toBeTruthy();
    expect(within(card('now')).getByText('через 5 хв')).toBeTruthy();
    expect(within(card('next')).getByText('Фізика')).toBeTruthy();
    setTime(at('09:30'));
    act(() => void vi.advanceTimersByTime(10_000));
    expect(within(card('now')).getByText('Фізика')).toBeTruthy();
    expect(within(card('next')).getByText('Історія')).toBeTruthy();
    setTime(at('12:00'));
    act(() => void vi.advanceTimersByTime(10_000));
    expect(within(card('now')).getByText('Заняття на сьогодні закінчилися')).toBeTruthy();
    // After the last lesson the list shows the next school day (Thursday).
    expect(screen.getByText(/Найближчий навчальний день/)).toBeTruthy();
    expect(within(screen.getByTestId('edu-list')).getByText('Хімія')).toBeTruthy();
  });

  it('before the first lesson', () => {
    setTime(at('07:00'));
    mount(state(edu()));
    expect(within(card('now')).getByText('Заняття ще не почалися')).toBeTruthy();
    expect(within(card('next')).getByText('Математика')).toBeTruthy();
  });

  it('marks a substitution and a cancelled lesson with a word, not only a colour', () => {
    mount(
      state(
        edu({
          subs: [
            {
              g: 0,
              date: '2026-12-23',
              n: 1,
              s: 'Хімія',
              t: 'Сидоренко',
              r: '32',
              o: 'Заміна вчителя',
            },
            { g: 0, date: '2026-12-23', n: 2, x: true },
          ],
        }),
      ),
    );
    expect(within(card('now')).getByText('Хімія')).toBeTruthy();
    expect(within(card('now')).getByText('Заміна')).toBeTruthy();
    expect(within(card('now')).getByText('Заміна вчителя')).toBeTruthy();
    // The cancelled lesson is not "next": the next real one is History.
    expect(within(card('next')).getByText('Історія')).toBeTruthy();
    const li = screen.getByTestId('edu-list').querySelectorAll('li');
    expect(li[1]!.className).toContain('is-cancelled');
    expect(within(li[1] as HTMLElement).getByText('Скасовано')).toBeTruthy();
  });

  it('a holiday replaces the timetable with its title', () => {
    mount(
      state(
        edu({ holidays: [{ from: '2026-12-22', to: '2026-12-26', title: 'Зимові канікули' }] }),
      ),
    );
    expect(screen.getByTestId('edu-holiday').textContent).toContain('Зимові канікули');
    expect(screen.queryByTestId('edu-list')).toBeNull();
  });

  it('a day without lessons says so and points to the next school day', () => {
    setTime(at('10:00', '2026-12-26'));
    mount(state(edu()));
    expect(screen.getAllByText('Сьогодні занять немає').length).toBeGreaterThan(0);
    expect(screen.getByText(/Найближчий навчальний день/)).toBeTruthy();
  });

  it('lessons without a bell are listed and never "now"', () => {
    mount(state(edu({ bells: [] })));
    expect(screen.queryByTestId('edu-now')).toBeNull();
    expect(screen.getByTestId('edu-list').querySelectorAll('li')).toHaveLength(3);
  });

  it('numerator and denominator weeks, and the swap flag', () => {
    const lessons = [
      { g: 0, d: 3, n: 1, s: 'Чисельник', w: 1 },
      { g: 0, d: 3, n: 1, s: 'Знаменник', w: 2 },
    ];
    // 2026-12-23 is ISO week 52: the denominator.
    mount(state(edu({ lessons })));
    expect(within(card('now')).getByText('Знаменник')).toBeTruthy();
    cleanup();
    mount(state(edu({ lessons, swap: true })));
    expect(within(card('now')).getByText('Чисельник')).toBeTruthy();
  });

  it('long texts stay whole', () => {
    const long = 'Д'.repeat(80);
    mount(state(edu({ lessons: [{ g: 0, d: 3, n: 1, s: long, t: long, r: 'Спортзал №2' }] })));
    expect(within(card('now')).getByText(long, { selector: '.edu-subject' })).toBeTruthy();
  });

  it('English page: English texts, translated fields and a Ukrainian fallback', () => {
    mount(
      state(
        edu({
          groups: [{ name: '5-А', tr: { en: { name: 'Form 5-A' } } }],
          lessons: [
            {
              g: 0,
              d: 3,
              n: 1,
              s: 'Математика',
              t: 'Іваненко',
              r: '12',
              tr: { en: { subject: 'Maths' } },
            },
          ],
        }),
        { langRotation: { langs: ['uk', 'en'], seconds: 15 } },
      ),
      'en',
    );
    expect(within(card('now')).getByText('Maths')).toBeTruthy();
    expect(within(card('now')).getByText('Now')).toBeTruthy();
    expect(within(card('now')).getByText('room 12')).toBeTruthy();
    // The teacher has no translation: transliterated (Resolution No. 55).
    expect(within(card('now')).getByText('Ivanenko')).toBeTruthy();
    expect(screen.getByText(/Form 5-A/)).toBeTruthy();
  });

  it('a damaged block shows a short message, never a crash', () => {
    mount(state({ own: 'x' }));
    expect(screen.getAllByText('Розклад недоступний: дані пошкоджені').length).toBeGreaterThan(0);
  });

  it('an education screen without a block (no access) says the timetable is unavailable', () => {
    mount(state(null));
    expect(screen.getAllByText('Розклад недоступний').length).toBeGreaterThan(0);
  });

  it('names the board for a school, not a clinic, when the organization has no subtitle', () => {
    mount(state(edu()));
    expect(screen.getByText(/Розклад занять/)).toBeTruthy();
  });
});

describe('an all-groups screen', () => {
  const many = (n: number) =>
    edu({
      own: null,
      groups: Array.from({ length: n }, (_, i) => ({ name: `Клас ${i + 1}` })),
      lessons: Array.from({ length: n }, (_, i) => ({
        g: i,
        d: 3,
        n: 1,
        s: `Урок ${i + 1}`,
        r: String(i + 1),
      })),
    });

  it('is a table: group, now, next, with pages that turn by themselves', () => {
    mount(state(many(20)));
    const rows = () => [...screen.getByTestId('edu-all').querySelectorAll('tbody tr')];
    expect(rows()).toHaveLength(8);
    expect(rows()[0]!.textContent).toContain('Клас 1');
    expect(rows()[0]!.textContent).toContain('Урок 1');
    expect(screen.getByText('Усі групи')).toBeTruthy();
    act(() => void vi.advanceTimersByTime(10_000));
    expect(rows()[0]!.textContent).toContain('Клас 9');
  });

  it('a group without lessons today says so', () => {
    mount(state(edu({ own: null, groups: [{ name: 'Порожній' }], lessons: [] })));
    // The table is measured on an invisible copy, so the word is there twice; the visible one is what counts.
    expect(within(screen.getByTestId('edu-all')).getByText('Сьогодні занять немає')).toBeTruthy();
  });

  it('no groups yet', () => {
    mount(state(edu({ own: null, groups: [], lessons: [] })));
    expect(screen.getByText('Груп ще немає')).toBeTruthy();
  });
});

describe('in the player', () => {
  function fakeSession(initial: SessionSnapshot) {
    let listener: ((s: SessionSnapshot) => void) | null = null;
    const session: PlayerSession = {
      start: vi.fn(),
      stop: vi.fn(),
      subscribe(l) {
        listener = l;
        l(initial);
        return () => (listener = null);
      },
    };
    return { session, push: (s: SessionSnapshot) => act(() => listener?.(s)) };
  }
  const snap = (s: PlayerState): SessionSnapshot => ({
    phase: 'board',
    code: null,
    state: s,
    offline: false,
  });
  const flush = async () => {
    for (let i = 0; i < 5; i++) await act(async () => void (await Promise.resolve()));
  };

  it('loads the education board from its chunk when the state has a timetable', async () => {
    const { session } = fakeSession(snap(state(edu())));
    render(<App session={session} />);
    await vi.dynamicImportSettled();
    await flush();
    expect(within(screen.getByTestId('edu-now')).getByText('Математика')).toBeTruthy();
  });

  it('a state without a timetable draws the ordinary board', async () => {
    const s = state(undefined, { doctors: [], floor: { number: 1, name: '' } });
    const { session } = fakeSession(snap(s));
    render(<App session={session} />);
    await flush();
    expect(screen.queryByTestId('edu-now')).toBeNull();
    expect(document.querySelector('.board.edu')).toBeNull();
  });

  it('an air-raid alert covers the timetable, and the timetable returns after it', async () => {
    const alert = {
      ...NO_ALERT,
      level: 'red' as const,
      since: '2026-12-23T06:40:00.000Z',
      data: true,
      oblast: 10,
      map: 'N'.repeat(27),
    };
    const { session, push } = fakeSession(snap(state(edu(), { alert })));
    render(<App session={session} />);
    await flush();
    expect(document.querySelector('.alert-screen')).not.toBeNull();
    expect(screen.queryByTestId('edu-now')).toBeNull();
    push(snap(state(edu())));
    await vi.dynamicImportSettled();
    await flush();
    expect(screen.getByTestId('edu-now')).toBeTruthy();
    expect(document.querySelector('.alert-screen')).toBeNull();
  });

  it('a closed access shows no timetable and no alert', async () => {
    const { session } = fakeSession(snap(state(undefined, { closed: true })));
    render(<App session={session} />);
    await flush();
    expect(screen.queryByTestId('edu-now')).toBeNull();
  });
});

describe('a day list for a screen reader and for a long day', () => {
  it('names the number of the lesson in words, and shows no bare dash for "no next lesson"', () => {
    setTime(at('09:30'));
    mount(state(edu()));
    const list = within(screen.getByTestId('edu-list'));
    const items = list.getAllByRole('listitem');
    expect(items[0]!.querySelector('.sr-only')!.textContent).toBe('урок 1, ');
    expect(items[2]!.querySelector('.sr-only')!.textContent).toBe('урок 3, ');
    setTime(at('10:40'));
    act(() => void vi.advanceTimersByTime(10_000));
    expect(within(card('next')).queryByText('—')).toBeNull();
    expect(within(card('next')).getByText('Немає наступного заняття')).toBeTruthy();
  });

  it('in English the word is "lesson", and a day of many lessons goes to pages with a pager', () => {
    setTime(at('09:30'));
    const many = Array.from({ length: 12 }, (_, i) => ({
      g: 0,
      d: 3,
      n: i + 1,
      s: `Subject ${i + 1}`,
    }));
    const bells = Array.from({ length: 12 }, (_, i) => ({
      n: i + 1,
      from: `${String(8 + i).padStart(2, '0')}:00`,
      to: `${String(8 + i).padStart(2, '0')}:45`,
    }));
    mount(state(edu({ lessons: many, bells })), 'en');
    const items = within(screen.getByTestId('edu-list')).getAllByRole('listitem');
    expect(items[0]!.querySelector('.sr-only')!.textContent).toBe('lesson 1, ');
    // Without layout (jsdom) the pages hold the fallback number of rows; the rest is not lost.
    expect(items.length).toBeLessThan(12);
    expect(screen.getByText('Page 1 of 2')).toBeTruthy();
  });
});

describe('an all-groups table', () => {
  it('an empty "Now" cell says why, an empty "Next" cell says there is none', () => {
    setTime(at('07:00'));
    mount(state(edu({ own: null })));
    const cells = within(screen.getByTestId('edu-all'))
      .getAllByRole('row')[1]!
      .querySelectorAll('td');
    expect(cells[0]!.querySelector('.sr-only')!.textContent).toBe('Заняття ще не почалися');
    setTime(at('12:00'));
    act(() => void vi.advanceTimersByTime(10_000));
    const after = within(screen.getByTestId('edu-all'))
      .getAllByRole('row')[1]!
      .querySelectorAll('td');
    expect(after[0]!.querySelector('.sr-only')!.textContent).toBe(
      'Заняття на сьогодні закінчилися',
    );
    expect(after[1]!.querySelector('.sr-only')!.textContent).toBe('Немає наступного заняття');
  });

  it('puts the dot between time and room only when both are there', () => {
    setTime(at('09:30'));
    mount(state(edu({ own: null })));
    const meta = [...document.querySelectorAll('.edu-cell-meta')].map((m) => m.textContent);
    expect(meta.every((m) => !m!.startsWith(' ·') && !m!.startsWith('·'))).toBe(true);
    expect(meta).toContain('09:25 · ауд. 31');
  });
});

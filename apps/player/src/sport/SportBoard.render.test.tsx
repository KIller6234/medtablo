// @vitest-environment jsdom
import { NO_ALERT, type PlayerState } from '@medtablo/shared';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App.js';
import { I18nProvider, makeI18n } from '../i18n.js';
import type { PlayerSession, SessionSnapshot } from '../session/session.js';
import SportBoard from './SportBoard.js';

// Wednesday 2026-12-23. Kyiv is UTC+2 in winter.
const at = (hhmm: string, date = '2026-12-23') => new Date(`${date}T${hhmm}:00+02:00`);
type Sport = {
  own: number | null;
  venues: { name: string; cap?: number; tr?: Record<string, Record<string, string>> }[];
  sections: {
    name: string;
    a?: number;
    b?: number;
    l?: string;
    tr?: Record<string, Record<string, string>>;
  }[];
  sessions: Record<string, unknown>[];
  changes: Record<string, unknown>[];
  holidays: Record<string, unknown>[];
  swap?: true;
};
const sport = (over: Partial<Sport> = {}): Sport => ({
  own: 0,
  venues: [{ name: 'Басейн', cap: 40 }, { name: 'Великий зал' }],
  sections: [
    { name: 'Плавання', a: 6, b: 9, l: 'Початківці' },
    { name: 'Волейбол', a: 14 },
  ],
  sessions: [
    { k: 0, v: 0, d: 3, f: '09:00', e: '10:00', c: 'Коваленко О. М.' },
    { k: 1, v: 0, d: 3, f: '09:30', e: '10:30', c: 'Бондаренко' },
    { k: 0, v: 0, d: 3, f: '12:00', e: '13:00' },
    { k: 1, v: 1, d: 3, f: '11:00', e: '12:00' },
    { k: 0, v: 0, d: 4, f: '08:00', e: '09:00' },
  ],
  changes: [],
  holidays: [],
  ...over,
});
const state = (sp: unknown, over: Partial<PlayerState> = {}): PlayerState => ({
  serverTime: '2026-12-23T06:00:00.000Z',
  organization: { name: 'Спортклуб «Атлет»', subtitle: '', logoUrl: null },
  floor: null,
  look: { theme: 'blue', largeText: false },
  doctors: [],
  languages: [],
  langRotation: { langs: ['uk'], seconds: 15 },
  sport: sp,
  ...over,
});
const mount = (s: PlayerState, lang = 'uk') =>
  render(
    <I18nProvider value={makeI18n(lang)}>
      <SportBoard state={s} now={() => new Date()} />
    </I18nProvider>,
  );
const setTime = (d: Date) => act(() => void vi.setSystemTime(d));
const tick = () => act(() => void vi.advanceTimersByTime(10_000));
const card = (kind: 'now' | 'next') => screen.getByTestId(`sport-${kind}`);

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'],
  });
  vi.setSystemTime(at('09:40'));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('a venue screen', () => {
  it('lists every running session with age, level, coach and the time left, and the next one', () => {
    mount(state(sport()));
    const now = within(card('now'));
    expect(now.getByText('Плавання')).toBeTruthy();
    expect(now.getByText('Волейбол')).toBeTruthy();
    expect(now.getByText('6–9 р. · Початківці')).toBeTruthy();
    expect(now.getByText('Коваленко О. М.')).toBeTruthy();
    expect(now.getByText('09:00–10:00')).toBeTruthy();
    expect(now.getByText('до кінця 20 хв')).toBeTruthy();
    expect(now.getByText('до кінця 50 хв')).toBeTruthy();
    expect(within(card('next')).getByText('12:00–13:00')).toBeTruthy();
    expect(screen.getAllByText(/Басейн/).length).toBeGreaterThan(0);
    // The session of another venue is not here; the list has the three of this venue today.
    const items = screen.getByTestId('sport-list').querySelectorAll('li');
    expect(items).toHaveLength(3);
    expect(items[0]!.className).toContain('is-now');
    // "Now" is a word and aria-current, not only a colour.
    expect(items[0]!.getAttribute('aria-current')).toBe('true');
    expect(within(items[0] as HTMLElement).getByText('Зараз')).toBeTruthy();
    expect(items[2]!.getAttribute('aria-current')).toBeNull();
  });

  it('moves on with the clock: break, end of the day pointing at the next day, the night', () => {
    mount(state(sport()));
    setTime(at('11:00'));
    tick();
    expect(within(card('now')).getByText('Зараз вільно')).toBeTruthy();
    expect(within(card('now')).getByText('через 60 хв')).toBeTruthy();
    expect(within(card('next')).getByText('12:00–13:00')).toBeTruthy();
    setTime(at('13:00'));
    tick();
    expect(within(card('now')).getByText('Заняття на сьогодні закінчилися')).toBeTruthy();
    expect(screen.getByText(/Найближче заняття/)).toBeTruthy();
    expect(within(screen.getByTestId('sport-list')).getByText('08:00–09:00')).toBeTruthy();
    setTime(at('02:00'));
    tick();
    expect(within(card('now')).getByText('Заняття ще не почалися')).toBeTruthy();
    expect(within(card('next')).getByText('09:00–10:00')).toBeTruthy();
  });

  it('a cancelled session is struck and labelled with a word; it is never "now"', () => {
    mount(state(sport({ changes: [{ i: 0, date: '2026-12-23', x: true }] })));
    const items = screen.getByTestId('sport-list').querySelectorAll('li');
    expect(items[0]!.className).toContain('is-off');
    expect(within(items[0] as HTMLElement).getByText('Скасовано')).toBeTruthy();
    expect(items[0]!.getAttribute('aria-current')).toBeNull();
    // The other session of that time is still running.
    expect(within(card('now')).getByText('Волейбол')).toBeTruthy();
    expect(within(card('now')).getByText('Скасовано')).toBeTruthy();
  });

  it('a new coach and a shifted time are "changed"; a move names the other hall in both places', () => {
    mount(
      state(
        sport({
          changes: [
            { i: 0, date: '2026-12-23', c: 'Нова', f: '09:30', e: '10:30', o: 'Заміна тренера' },
            { i: 3, date: '2026-12-23', v: 0 },
          ],
        }),
      ),
    );
    expect(within(card('now')).getAllByText('Змінено').length).toBeGreaterThan(0);
    expect(within(card('now')).getByText('Нова')).toBeTruthy();
    expect(within(card('now')).getByText('Заміна тренера')).toBeTruthy();
    expect(screen.getAllByText(/Змінено, із залу «Великий зал»/).length).toBeGreaterThan(0);
    cleanup();
    // The old hall: moved away, struck.
    mount(state(sport({ own: 1, changes: [{ i: 3, date: '2026-12-23', v: 0 }] })));
    expect(
      within(screen.getByTestId('sport-list')).getByText('Перенесено у зал «Басейн»'),
    ).toBeTruthy();
  });

  it('a holiday replaces the schedule with its title', () => {
    mount(
      state(sport({ holidays: [{ from: '2026-12-22', to: '2026-12-24', title: 'Змагання' }] })),
    );
    expect(screen.getByTestId('sport-holiday').textContent).toContain('Змагання');
    expect(screen.getByText('Вихідний, занять немає')).toBeTruthy();
  });

  it('a day without sessions says so', () => {
    setTime(at('10:00', '2026-12-27'));
    mount(state(sport({ sessions: [] })));
    expect(screen.getAllByText('Сьогодні занять немає').length).toBeGreaterThan(0);
  });

  it('odd and even weeks, and the swap flag', () => {
    const sessions = [
      { k: 0, v: 0, d: 3, f: '09:00', e: '10:00', w: 1, c: 'Непарний' },
      { k: 0, v: 0, d: 3, f: '09:00', e: '10:00', w: 2, c: 'Парний' },
    ];
    mount(state(sport({ sessions })));
    // 2026-12-23 is in an even week of the count.
    expect(within(card('now')).getByText('Парний')).toBeTruthy();
    cleanup();
    mount(state(sport({ sessions, swap: true })));
    expect(within(card('now')).getByText('Непарний')).toBeTruthy();
  });

  it('long names stay whole', () => {
    const long = 'Д'.repeat(60);
    mount(
      state(
        sport({
          sections: [{ name: long }],
          sessions: [{ k: 0, v: 0, d: 3, f: '09:00', e: '10:00', c: 'К'.repeat(80) }],
        }),
      ),
    );
    expect(within(card('now')).getByText(long)).toBeTruthy();
    expect(within(card('now')).getByText('К'.repeat(80))).toBeTruthy();
  });

  it('English page: English texts, translated fields and a Ukrainian fallback', () => {
    mount(
      state(
        sport({
          sections: [{ name: 'Плавання', a: 6, b: 9, tr: { en: { name: 'Swimming' } } }],
          sessions: [
            {
              k: 0,
              v: 0,
              d: 3,
              f: '09:00',
              e: '10:00',
              c: 'Коваленко',
              tr: { en: { coach: 'Kovalenko' } },
            },
          ],
        }),
        { langRotation: { langs: ['uk', 'en'], seconds: 15 } },
      ),
      'en',
    );
    expect(within(card('now')).getByText('Swimming')).toBeTruthy();
    expect(within(card('now')).getByText('Now in the hall')).toBeTruthy();
    expect(within(card('now')).getByText('ages 6–9')).toBeTruthy();
    expect(within(card('now')).getByText('Kovalenko')).toBeTruthy();
    cleanup();
    mount(
      state(sport({ sessions: [{ k: 0, v: 0, d: 3, f: '09:00', e: '10:00', c: 'Коваленко' }] })),
      'en',
    );
    expect(within(card('now')).getByText('Коваленко').getAttribute('lang')).toBe('uk');
  });

  it('a damaged block shows a short message, never a crash; no access says unavailable', () => {
    mount(state({ own: 'x' }));
    expect(screen.getAllByText('Розклад недоступний: дані пошкоджені').length).toBeGreaterThan(0);
    cleanup();
    mount(state(null));
    expect(screen.getAllByText('Розклад недоступний').length).toBeGreaterThan(0);
  });

  it('names the board for a club, not a clinic, when the organization has no subtitle', () => {
    mount(state(sport()));
    expect(screen.getByText(/Розклад тренувань/)).toBeTruthy();
  });
});

describe('many sessions at once', () => {
  it('the cards show a few entries and a count for the rest, never a cut line', () => {
    const sessions = Array.from({ length: 6 }, (_, i) => ({
      k: 0,
      v: 0,
      d: 3,
      f: '09:00',
      e: '10:00',
      c: `Тренер ${i}`,
    })).concat(
      Array.from({ length: 4 }, (_, i) => ({
        k: 0,
        v: 0,
        d: 3,
        f: '12:00',
        e: '13:00',
        c: `Далі ${i}`,
      })),
    );
    mount(state(sport({ sessions })));
    expect(within(card('now')).getAllByRole('listitem')).toHaveLength(4);
    expect(within(card('now')).getByText('ще занять: 3')).toBeTruthy();
    expect(within(card('next')).getAllByRole('listitem')).toHaveLength(3);
    expect(within(card('next')).getByText('ще занять: 2')).toBeTruthy();
  });

  it('a day where every session is cancelled says so, not "no sessions"', () => {
    mount(
      state(
        sport({
          sessions: [
            { k: 0, v: 0, d: 3, f: '09:00', e: '10:00' },
            { k: 1, v: 0, d: 3, f: '12:00', e: '13:00' },
          ],
          changes: [
            { i: 0, date: '2026-12-23', x: true },
            { i: 1, date: '2026-12-23', x: true },
          ],
        }),
      ),
    );
    expect(within(card('now')).getByText('Сьогодні всі заняття скасовано')).toBeTruthy();
    expect(screen.queryByText('Сьогодні занять немає')).toBeNull();
  });

  it('no pager when everything fits one page', () => {
    mount(state(sport({ own: null })));
    expect(document.querySelector('.pager')).toBeNull();
  });
});

describe('an all-venues screen', () => {
  const many = (n: number) =>
    sport({
      own: null,
      venues: Array.from({ length: n }, (_, i) => ({ name: `Зал ${i + 1}` })),
      sections: [{ name: 'Секція' }],
      sessions: Array.from({ length: n }, (_, i) => ({
        k: 0,
        v: i,
        d: 3,
        f: '09:00',
        e: '10:00',
        c: `Тренер ${i + 1}`,
      })),
    });

  it('is a table: venue, now, next, with pages that turn by themselves', () => {
    mount(state(many(14)));
    const rows = () => [...screen.getByTestId('sport-all').querySelectorAll('tbody tr')];
    expect(rows()).toHaveLength(6);
    expect(rows()[0]!.textContent).toContain('Зал 1');
    expect(rows()[0]!.textContent).toContain('Тренер 1');
    expect(screen.getByText('Усі зали')).toBeTruthy();
    act(() => void vi.advanceTimersByTime(10_000));
    expect(rows()[0]!.textContent).toContain('Зал 7');
  });

  it('a free hall says so, a cancelled running session is shown struck, many entries are cut with a count', () => {
    const sessions = Array.from({ length: 5 }, (_, i) => ({
      k: 0,
      v: 0,
      d: 3,
      f: '09:00',
      e: '10:00',
      c: `Т${i}`,
    }));
    mount(
      state(
        sport({
          own: null,
          sessions: [...sessions, { k: 0, v: 1, d: 3, f: '09:00', e: '10:00' }],
          changes: [{ i: 5, date: '2026-12-23', x: true }],
        }),
      ),
    );
    const rows = [...screen.getByTestId('sport-all').querySelectorAll('tbody tr')];
    expect(rows[0]!.textContent).toContain('ще занять: 4');
    expect(rows[1]!.textContent).toContain('Скасовано');
    cleanup();
    setTime(at('15:00'));
    mount(state(sport({ own: null })));
    expect(screen.getAllByText('Вільно').length).toBeGreaterThan(0);
  });

  it('no venues yet', () => {
    mount(state(sport({ own: null, venues: [], sections: [], sessions: [] })));
    expect(screen.getByText('Залів ще немає')).toBeTruthy();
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

  it('loads the sport board from its chunk when the state has a schedule', async () => {
    const { session } = fakeSession(snap(state(sport())));
    render(<App session={session} />);
    await vi.dynamicImportSettled();
    await flush();
    expect(within(screen.getByTestId('sport-now')).getByText('Плавання')).toBeTruthy();
  });

  it('a state without a schedule draws the ordinary board', async () => {
    const { session } = fakeSession(
      snap(state(undefined, { doctors: [], floor: { number: 1, name: '' } })),
    );
    render(<App session={session} />);
    await flush();
    expect(screen.queryByTestId('sport-now')).toBeNull();
    expect(document.querySelector('.board.sport')).toBeNull();
  });

  it('an air-raid alert covers the schedule, and the schedule returns after it', async () => {
    const alert = {
      ...NO_ALERT,
      level: 'red' as const,
      since: '2026-12-23T06:40:00.000Z',
      data: true,
      oblast: 10,
      map: 'N'.repeat(27),
    };
    const { session, push } = fakeSession(snap(state(sport(), { alert })));
    render(<App session={session} />);
    await flush();
    expect(document.querySelector('.alert-screen')).not.toBeNull();
    expect(screen.queryByTestId('sport-now')).toBeNull();
    push(snap(state(sport())));
    await vi.dynamicImportSettled();
    await flush();
    expect(screen.getByTestId('sport-now')).toBeTruthy();
    expect(document.querySelector('.alert-screen')).toBeNull();
  });

  it('a closed access shows no schedule and no alert', async () => {
    const { session } = fakeSession(snap(state(undefined, { closed: true })));
    render(<App session={session} />);
    await flush();
    expect(screen.queryByTestId('sport-now')).toBeNull();
  });
});

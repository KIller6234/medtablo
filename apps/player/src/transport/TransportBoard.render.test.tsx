// @vitest-environment jsdom
import { NO_ALERT, type PlayerState } from '@medtablo/shared';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App.js';
import { I18nProvider, makeI18n } from '../i18n.js';
import type { PlayerSession, SessionSnapshot } from '../session/session.js';
import TransportBoard from './TransportBoard.js';

// Wednesday 2026-12-23. Kyiv is UTC+2 in winter.
const at = (hhmm: string, date = '2026-12-23') => new Date(`${date}T${hhmm}:00+02:00`);
type Tr = Record<string, Record<string, string>>;
type Dep = Record<string, unknown>;
interface Transport {
  own: number | null;
  ps: number;
  soon: number;
  hz: number;
  g?: 1;
  cut?: true;
  stops: { name: string; tr?: Tr }[];
  routes: { name: string; c?: string; k?: number; d?: string; tr?: Tr }[];
  deps: Dep[];
  changes: Record<string, unknown>[];
  holidays: Record<string, unknown>[];
}
const dep = (r: number, f: string, over: Dep = {}): Dep => ({ r, s: 0, w: 127, f, ...over });
const transport = (over: Partial<Transport> = {}): Transport => ({
  own: null,
  ps: 10,
  soon: 10,
  hz: 6,
  stops: [{ name: 'Автовокзал' }, { name: 'Вокзал' }],
  routes: [
    { name: '101', c: 'Захід-Транс', k: 1, d: 'Київ' },
    { name: '204', d: 'Львів' },
  ],
  deps: [
    dep(0, '09:30', { p: '2', c: 2 }),
    dep(0, '09:45', { p: '2' }),
    dep(1, '10:30', { p: '4', c: 3, m: 20, o: 'Затримка на трасі' }),
    dep(1, '11:00', { c: 4 }),
    dep(0, '12:00', { p: '10', s: 1 }),
  ],
  changes: [],
  holidays: [],
  ...over,
});
const state = (c: unknown, over: Partial<PlayerState> = {}): PlayerState => ({
  serverTime: '2026-12-23T07:40:00.000Z',
  organization: { name: 'Вокзал', subtitle: '', logoUrl: null },
  floor: null,
  look: { theme: 'blue', largeText: false },
  doctors: [],
  languages: [],
  langRotation: { langs: ['uk'], seconds: 15 },
  transport: c,
  ...over,
});
const mount = (s: PlayerState, lang = 'uk') =>
  render(
    <I18nProvider value={makeI18n(lang)}>
      <TransportBoard state={s} now={() => new Date()} />
    </I18nProvider>,
  );
const list = () => within(screen.getByTestId('transport-list'));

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

describe('the list of departures', () => {
  it('lists the next departures by time with a state word for each, never colour alone', () => {
    mount(state(transport()));
    const rows = screen.getByTestId('transport-list').querySelectorAll('tbody.transport-row');
    // 09:30 left 10 min ago (kept 3 min only): not listed; 09:45 is the card above, not a row
    expect(rows).toHaveLength(3);
    expect(list().getAllByText('За розкладом').length).toBeGreaterThan(0);
    expect(list().getByText('Затримка +20 хв')).toBeTruthy();
    expect(list().getByText('Скасовано')).toBeTruthy();
    expect(list().getByText('Затримка на трасі')).toBeTruthy();
    // the delayed one shows the new time with the old struck out
    expect(list().getByText('10:50')).toBeTruthy();
    expect(list().getByText('10:30').closest('s')).not.toBeNull();
  });

  it('the next departure is a big card; "soon" is a word', () => {
    mount(state(transport()));
    const next = within(screen.getByTestId('transport-next'));
    expect(next.getByText('Найближче відправлення')).toBeTruthy();
    expect(next.getByText('09:45')).toBeTruthy();
    expect(next.getByText('Платформа: 2')).toBeTruthy();
    expect(next.getByText('Скоро')).toBeTruthy();
    // a departure stands once: the card's row is not repeated in the list (a screen reader would read it twice)
    expect(list().queryByText('09:45')).toBeNull();
  });

  it('a cancelled departure is struck through and keeps its word; it is never the next one', () => {
    mount(state(transport({ deps: [dep(0, '09:50', { c: 4 }), dep(1, '10:20')] })));
    const rows = screen.getByTestId('transport-list').querySelectorAll('tbody.transport-row');
    expect(rows[0]!.className).toContain('is-cancelled');
    expect(list().getByText('Скасовано')).toBeTruthy();
    expect(within(screen.getByTestId('transport-next')).getByText('10:20')).toBeTruthy();
  });

  it('an empty cell is a dash with text for a screen reader', () => {
    mount(state(transport({ deps: [dep(0, '09:50'), dep(1, '10:00')] })));
    expect(list().getByText('платформа не вказана')).toBeTruthy();
    expect(
      within(screen.getByTestId('transport-next')).getByText('платформа не вказана'),
    ).toBeTruthy();
  });

  it('a stop screen names the stop as the place and does not repeat it; an all-stops screen does', () => {
    mount(state(transport({ own: 0 })));
    expect(screen.getAllByText(/Автовокзал/).length).toBeGreaterThan(0);
    expect(list().queryByText('Автовокзал')).toBeNull();
    cleanup();
    mount(state(transport({ deps: [dep(0, '09:50', { s: 1 }), dep(1, '10:20', { s: 1 })] })));
    expect(list().getByText('Вокзал')).toBeTruthy();
    expect(screen.getByText(/Усі зупинки/)).toBeTruthy();
  });

  it('grouping by platform: a heading per group, numbers before text, none last', () => {
    mount(
      state(
        transport({
          g: 1,
          deps: [
            dep(0, '09:50', { p: '10' }),
            dep(1, '09:55', { p: '2' }),
            dep(1, '10:10'),
            dep(0, '10:20', { p: '10' }),
          ],
        }),
      ),
    );
    const heads = [
      ...screen.getByTestId('transport-list').querySelectorAll('.transport-group'),
    ].map((h) => h.textContent);
    expect(heads).toEqual(['Платформа 2', 'Платформа 10', 'Платформа не вказана']);
  });

  it('a delay across midnight is found after midnight with the "next day" word', () => {
    vi.setSystemTime(at('23:50'));
    mount(state(transport({ deps: [dep(0, '23:40', { c: 3, m: 30 }), dep(1, '23:59')] })));
    expect(list().getByText('00:10')).toBeTruthy();
    expect(list().getByText('наступної доби')).toBeTruthy();
  });

  it('long texts stay whole', () => {
    const long = 'Дуже довга назва напрямку '.repeat(3).trim();
    mount(
      state(transport({ routes: [{ name: 'А'.repeat(60), d: long }], deps: [dep(0, '09:50')] })),
    );
    expect(screen.getByText(long)).toBeTruthy();
  });

  it('a huge timetable builds a bounded table and measuring copy (never tens of thousands of nodes)', () => {
    const many = Array.from({ length: 2900 }, (_, i) =>
      dep(
        i % 2,
        `${String(10 + (Math.floor(i / 240) % 12)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`,
      ),
    );
    mount(state(transport({ ps: 5, deps: many })));
    // visible page (5) + the measuring copy (at most 5 rows x 4 pages), plus the card's row is not a table row
    expect(document.querySelectorAll('tbody.transport-row').length).toBeLessThanOrEqual(5 + 20);
    expect(
      document.querySelectorAll('.sector-measure tbody.transport-row').length,
    ).toBeLessThanOrEqual(20);
    expect(document.querySelector('.pager')?.textContent).toMatch(/4/);
  });

  it('a delayed departure that has left still shows the new time, with the planned one marked for a reader', () => {
    vi.setSystemTime(at('09:42'));
    mount(state(transport({ deps: [dep(0, '09:30', { c: 3, m: 12 }), dep(1, '10:20')] })));
    const row = screen.getByTestId('transport-list').querySelector('tbody.transport-row')!;
    expect(within(row as HTMLElement).getByText('09:42')).toBeTruthy();
    expect(row.querySelector('.transport-was .sr-only')?.textContent).toContain('за розкладом');
    expect(row.querySelector('.transport-was s')?.textContent).toBe('09:30');
  });

  it('a route without a direction says so to a screen reader', () => {
    mount(
      state(
        transport({
          routes: [{ name: '101' }, { name: '204' }],
          deps: [dep(0, '09:50'), dep(1, '10:20')],
        }),
      ),
    );
    expect(screen.getAllByText('напрямок не вказано').length).toBeGreaterThan(0);
  });

  it('says "not everything is shown" when the list was cut, and nothing otherwise', () => {
    mount(state(transport({ cut: true })));
    expect(screen.getByText('Показано не всі відправлення')).toBeTruthy();
    cleanup();
    mount(state(transport()));
    expect(screen.queryByText('Показано не всі відправлення')).toBeNull();
  });

  it('pages: no more rows than the setting, a pager says which page', () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      dep(i % 2, `${String(10 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '10'}`),
    );
    mount(state(transport({ ps: 5, deps: many })));
    expect(
      screen.getByTestId('transport-list').querySelectorAll('tbody.transport-row'),
    ).toHaveLength(5);
    expect(document.querySelector('.pager')?.textContent).toMatch(/1/);
  });
});

describe('moves with the clock and the data', () => {
  it('a departure that has left stays three minutes as "departed", then goes', () => {
    mount(state(transport({ deps: [dep(0, '09:38'), dep(1, '10:20')] })));
    expect(list().getByText('Відправлено')).toBeTruthy();
    cleanup();
    vi.setSystemTime(at('09:45'));
    mount(state(transport({ deps: [dep(0, '09:38'), dep(1, '10:20')] })));
    expect(screen.queryByText('Відправлено')).toBeNull();
  });

  it('no departures ahead says so; a holiday says there will be no trips', () => {
    mount(state(transport({ deps: [] })));
    expect(screen.getByText('Найближчих відправлень немає')).toBeTruthy();
    cleanup();
    mount(
      state(
        transport({
          holidays: [{ from: '2026-12-23', to: '2026-12-24', title: 'Санітарний день' }],
        }),
      ),
    );
    expect(screen.getByTestId('transport-holiday')).toBeTruthy();
    expect(screen.getByText('Санітарний день')).toBeTruthy();
    expect(screen.getByText('Рейсів не буде')).toBeTruthy();
  });

  it('a change of the date applies: platform and a cancellation', () => {
    mount(
      state(
        transport({
          deps: [dep(0, '10:00', { p: '1' })],
          changes: [{ i: 0, date: '2026-12-23', c: 4 }],
        }),
      ),
    );
    expect(list().getByText('Скасовано')).toBeTruthy();
  });
});

describe('languages and damaged data', () => {
  it('English page: English texts, translated fields and a Ukrainian fallback', () => {
    mount(
      state(
        transport({
          own: 0,
          routes: [
            { name: '101', d: 'Київ', tr: { en: { destination: 'Kyiv' } } },
            { name: '204', d: 'Львів' },
          ],
          deps: [dep(0, '09:50'), dep(1, '10:20', { c: 4 })],
        }),
      ),
      'en',
    );
    expect(screen.getAllByText(/Departures/).length).toBeGreaterThan(0);
    expect(screen.getByText('Kyiv')).toBeTruthy();
    expect(list().getByText('Львів')).toBeTruthy();
    expect(list().getByText('Cancelled')).toBeTruthy();
  });

  it('a damaged block shows a short message, never a crash; no access says unavailable', () => {
    mount(state({ nope: 1 }));
    expect(screen.getByText('Відправлення недоступні: дані пошкоджені')).toBeTruthy();
    cleanup();
    mount(state(null));
    expect(screen.getByText('Відправлення недоступні')).toBeTruthy();
  });

  it('no stops yet; the board is named "Відправлення" when the organization has no subtitle', () => {
    mount(state(transport({ stops: [], routes: [], deps: [] })));
    expect(screen.getByText('Зупинок ще немає')).toBeTruthy();
    expect(screen.getAllByText(/Відправлення/).length).toBeGreaterThan(0);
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

  it('loads the transport board from its chunk when the state has departures', async () => {
    const { session } = fakeSession(snap(state(transport())));
    render(<App session={session} />);
    await vi.dynamicImportSettled();
    await flush();
    expect(screen.getByTestId('transport-next')).toBeTruthy();
  });

  it('a state without departures draws the ordinary board', async () => {
    const { session } = fakeSession(
      snap(state(undefined, { doctors: [], floor: { number: 1, name: '' } })),
    );
    render(<App session={session} />);
    await flush();
    expect(screen.queryByTestId('transport-next')).toBeNull();
  });

  it('an air-raid alert covers the board, and the board returns after it', async () => {
    const alert = {
      ...NO_ALERT,
      level: 'red' as const,
      since: '2026-12-23T07:40:00.000Z',
      data: true,
      oblast: 10,
      map: 'N'.repeat(27),
    };
    const { session, push } = fakeSession(snap(state(transport(), { alert })));
    render(<App session={session} />);
    await flush();
    expect(document.querySelector('.alert-screen')).not.toBeNull();
    expect(screen.queryByTestId('transport-next')).toBeNull();
    push(snap(state(transport())));
    await vi.dynamicImportSettled();
    await flush();
    expect(screen.getByTestId('transport-next')).toBeTruthy();
    expect(document.querySelector('.alert-screen')).toBeNull();
  });

  it('a closed access shows no board and no alert', async () => {
    const { session } = fakeSession(snap(state(undefined, { closed: true })));
    render(<App session={session} />);
    await flush();
    expect(screen.queryByTestId('transport-next')).toBeNull();
  });
});

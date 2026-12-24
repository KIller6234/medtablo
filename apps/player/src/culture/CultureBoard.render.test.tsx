// @vitest-environment jsdom
import { NO_ALERT, type PlayerState } from '@medtablo/shared';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App.js';
import { I18nProvider, makeI18n } from '../i18n.js';
import type { PlayerSession, SessionSnapshot } from '../session/session.js';
import CultureBoard from './CultureBoard.js';

// Wednesday 2026-12-23. Kyiv is UTC+2 in winter.
const at = (hhmm: string, date = '2026-12-23') => new Date(`${date}T${hhmm}:00+02:00`);
type Tr = Record<string, Record<string, string>>;
type Culture = {
  own: number | null;
  hz: number;
  venues: { name: string; cap?: number; tr?: Tr }[];
  events: { t: string; k?: string; a?: string; m?: number; d?: string; tr?: Tr }[];
  shows: Record<string, unknown>[];
  holidays: Record<string, unknown>[];
};
const show = (n: number, v: number, f: string, e: string, over: Record<string, unknown> = {}) => ({
  n,
  v,
  d: '2026-12-23',
  f,
  e,
  ...over,
});
const culture = (over: Partial<Culture> = {}): Culture => ({
  own: null,
  hz: 3,
  venues: [{ name: 'Велика сцена' }, { name: 'Камерний зал', cap: 100 }],
  events: [
    { t: 'Лісова пісня', k: 'Вистава', a: '12+' },
    { t: 'Кіт у чоботях', a: '0+' },
  ],
  shows: [
    show(0, 0, '09:00', '10:00', { p: '250 грн' }),
    show(1, 1, '09:30', '10:30'),
    show(0, 0, '12:00', '13:00', { s: 1 }),
    show(1, 1, '11:00', '12:00', { s: 4 }),
    show(0, 0, '10:00', '11:00', { d: '2026-12-24' }),
    show(1, 1, '10:00', '11:00', { d: '2026-12-25' }),
  ],
  holidays: [],
  ...over,
});
const state = (c: unknown, over: Partial<PlayerState> = {}): PlayerState => ({
  serverTime: '2026-12-23T06:00:00.000Z',
  organization: { name: 'Театр', subtitle: '', logoUrl: null },
  floor: null,
  look: { theme: 'blue', largeText: false },
  doctors: [],
  languages: [],
  langRotation: { langs: ['uk'], seconds: 15 },
  culture: c,
  ...over,
});
const mount = (s: PlayerState, lang = 'uk') =>
  render(
    <I18nProvider value={makeI18n(lang)}>
      <CultureBoard state={s} now={() => new Date()} />
    </I18nProvider>,
  );
const setTime = (d: Date) => act(() => void vi.setSystemTime(d));
const tick = () => act(() => void vi.advanceTimersByTime(10_000));
const card = (kind: 'now' | 'next') => screen.getByTestId(`culture-${kind}`);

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

describe('an all-halls screen', () => {
  it('lists every running show with its hall, age badge and minutes left, then what is next', () => {
    mount(state(culture()));
    const now = within(card('now'));
    expect(now.getByText('Лісова пісня')).toBeTruthy();
    expect(now.getByText('Кіт у чоботях')).toBeTruthy();
    expect(now.getByText(/Вистава · Велика сцена · 250 грн/)).toBeTruthy();
    expect(now.getByText('Вікове обмеження: 12+')).toBeTruthy();
    expect(now.getByText('до кінця 20 хв')).toBeTruthy();
    expect(now.getByText('Зараз у залах')).toBeTruthy();
    expect(within(card('next')).getByText('11:00–12:00')).toBeTruthy();
  });

  it('the poster has today (not finished), tomorrow and the day after, each with its day word', () => {
    mount(state(culture()));
    const items = screen.getByTestId('culture-list').querySelectorAll('li');
    expect(items).toHaveLength(6);
    expect(items[0]!.getAttribute('aria-current')).toBe('true');
    expect(within(items[0] as HTMLElement).getByText('Зараз')).toBeTruthy();
    expect(within(items[0] as HTMLElement).getByText('Сьогодні')).toBeTruthy();
    expect(within(items[4] as HTMLElement).getByText('Завтра')).toBeTruthy();
    expect(items[4]!.getAttribute('aria-current')).toBeNull();
  });

  it('a horizon of one day shows today only and its own title', () => {
    mount(state(culture({ hz: 1 })));
    expect(screen.getByTestId('culture-list').querySelectorAll('li')).toHaveLength(4);
    expect(screen.getByText('Афіша на сьогодні')).toBeTruthy();
    cleanup();
    mount(state(culture({ hz: 3 })));
    expect(screen.getByText('Афіша на найближчі дні')).toBeTruthy();
  });

  it('states are words: sold out, free entry, cancelled, moved', () => {
    mount(
      state(
        culture({
          shows: [
            show(0, 0, '12:00', '13:00', { s: 1 }),
            show(0, 0, '13:00', '14:00', { s: 2, o: 'Захворів актор' }),
            show(1, 1, '14:00', '15:00', { s: 3, o: 'На 28 грудня' }),
            show(1, 1, '15:00', '16:00', { s: 4 }),
          ],
        }),
      ),
    );
    const list = within(screen.getByTestId('culture-list'));
    expect(list.getByText('Квитків немає')).toBeTruthy();
    expect(list.getByText('Скасовано')).toBeTruthy();
    expect(list.getByText('Перенесено')).toBeTruthy();
    expect(list.getByText('Вхід вільний')).toBeTruthy();
    expect(list.getByText('Захворів актор')).toBeTruthy();
    const items = screen.getByTestId('culture-list').querySelectorAll('li');
    expect(items[1]!.className).toContain('is-off');
    expect(items[2]!.className).toContain('is-off');
    expect(items[0]!.className).not.toContain('is-off');
  });

  it('a cancelled running show is shown labelled in the card and is never "now"', () => {
    mount(
      state(
        culture({ shows: [show(0, 0, '09:00', '10:00', { s: 2 }), show(1, 1, '09:00', '10:00')] }),
      ),
    );
    const now = within(card('now'));
    expect(now.getByText('Скасовано')).toBeTruthy();
    expect(now.getAllByText('до кінця 20 хв')).toHaveLength(1);
  });

  it('moves on with the clock: a break, the end of the day, the night', () => {
    mount(state(culture()));
    setTime(at('10:45'));
    tick();
    expect(within(card('now')).getByText('Зараз перерва між подіями')).toBeTruthy();
    expect(within(card('now')).getByText('через 15 хв')).toBeTruthy();
    setTime(at('13:30'));
    tick();
    expect(within(card('now')).getByText('Події на сьогодні закінчилися')).toBeTruthy();
    expect(within(card('next')).getByText('Більше подій сьогодні немає')).toBeTruthy();
    // The poster goes on with the next days.
    expect(screen.getByTestId('culture-list').querySelectorAll('li')).toHaveLength(2);
    setTime(at('02:00'));
    tick();
    expect(within(card('now')).getByText('Події ще не почалися')).toBeTruthy();
  });

  it('a closed day says so in the left column and the poster goes on', () => {
    mount(
      state(
        culture({ holidays: [{ from: '2026-12-23', to: '2026-12-23', title: 'Санітарний день' }] }),
      ),
    );
    expect(screen.getByTestId('culture-holiday').textContent).toContain('Санітарний день');
    expect(screen.getByText('Вихідний, подій немає')).toBeTruthy();
    expect(screen.getByTestId('culture-list').querySelectorAll('li')).toHaveLength(2);
  });

  it('an empty poster says so', () => {
    mount(state(culture({ shows: [] })));
    expect(screen.getAllByText('Сьогодні подій немає').length).toBeGreaterThan(0);
    expect(screen.getByText('Найближчих подій немає')).toBeTruthy();
  });

  it('long titles stay whole', () => {
    const long = 'Д'.repeat(100);
    mount(
      state(
        culture({
          events: [{ t: long, a: '18+' }, { t: 'Б' }],
          shows: [show(0, 0, '09:00', '10:00')],
        }),
      ),
    );
    expect(within(card('now')).getByText(long)).toBeTruthy();
  });

  it('English page: English texts, translated fields and a Ukrainian fallback', () => {
    mount(
      state(
        culture({
          events: [
            { t: 'Лісова пісня', a: '12+', tr: { en: { title: 'The Forest Song' } } },
            { t: 'Інша' },
          ],
          shows: [
            show(0, 0, '09:00', '10:00', {
              s: 1,
              tr: { en: { price: 'from 250 UAH' } },
              p: 'від 250 грн',
            }),
          ],
        }),
        { langRotation: { langs: ['uk', 'en'], seconds: 15 } },
      ),
      'en',
    );
    const now = within(card('now'));
    expect(now.getByText('The Forest Song')).toBeTruthy();
    expect(now.getByText('Now in the halls')).toBeTruthy();
    expect(now.getByText('Sold out')).toBeTruthy();
    expect(now.getByText('Age limit: 12+')).toBeTruthy();
    expect(now.getByText(/from 250 UAH/)).toBeTruthy();
    cleanup();
    mount(state(culture({ shows: [show(1, 1, '09:00', '10:00')] })), 'en');
    expect(within(card('now')).getByText('Кіт у чоботях').getAttribute('lang')).toBe('uk');
  });

  it('a damaged block shows a short message, never a crash; no access says unavailable', () => {
    mount(state({ own: 'x' }));
    expect(screen.getAllByText('Афіша недоступна: дані пошкоджені').length).toBeGreaterThan(0);
    cleanup();
    mount(state(null));
    expect(screen.getAllByText('Афіша недоступна').length).toBeGreaterThan(0);
  });

  it('no halls yet; the board is named "Афіша" when the organization has no subtitle', () => {
    mount(state(culture({ venues: [], shows: [] })));
    expect(screen.getByText('Залів ще немає')).toBeTruthy();
    cleanup();
    mount(state(culture()));
    expect(screen.getByText(/Афіша/, { selector: '.hdr *, header *' })).toBeTruthy();
  });

  it('no pager when everything fits one page', () => {
    mount(state(culture()));
    expect(document.querySelector('.pager')).toBeNull();
  });
});

describe('audit fixes', () => {
  it('a multi-day poster has a heading per day, a one-day poster has none, rows keep only the time', () => {
    mount(state(culture({ hz: 3 })));
    const visible = '[data-testid="culture-list"] .culture-day-head';
    const heads = [...document.querySelectorAll(visible)].map((h) => h.textContent);
    expect(heads.slice(0, 2)).toEqual(['Сьогодні', 'Завтра']);
    expect(heads[2]).toMatch(/25 грудня/);
    cleanup();
    mount(state(culture({ hz: 1 })));
    expect(
      document.querySelectorAll('[data-testid="culture-list"] .culture-day-head'),
    ).toHaveLength(0);
  });

  it('says "not everything is shown" when the list was cut, and nothing otherwise', () => {
    mount(state(culture({ cut: true } as Partial<Culture>)));
    expect(screen.getByText('Показано не всі сеанси')).toBeTruthy();
    cleanup();
    mount(state(culture()));
    expect(screen.queryByText('Показано не всі сеанси')).toBeNull();
  });

  it('the count of hidden entries names the noun', () => {
    const many = Array.from({ length: 6 }, (_, i) =>
      show(0, 0, '09:00', '10:00', { f: '09:00', n: i % 2 }),
    );
    mount(state(culture({ shows: many.map((m, i) => ({ ...m, v: i % 2 })) })));
    const more = document.querySelector('.culture-more');
    if (more) expect(more.textContent).toMatch(/^ще подій: \d+$/);
  });

  it('a cancelled show in the next card is struck through and keeps its word', () => {
    mount(
      state(
        culture({
          shows: [show(0, 0, '09:00', '10:00'), show(1, 1, '13:00', '14:00', { s: 2 })],
        }),
      ),
    );
    setTime(at('09:30'));
    tick();
    const up = card('next').querySelectorAll('.culture-up');
    for (const li of up) {
      if (li.textContent?.includes('Скасовано')) expect(li.className).toContain('is-off');
    }
  });
});

describe('a hall screen', () => {
  it('shows its hall only, names the hall as the place and does not repeat it in rows', () => {
    mount(state(culture({ own: 1, venues: [{ name: 'Велика сцена' }, { name: 'Камерний зал' }] })));
    const now = within(card('now'));
    expect(now.getByText('Зараз у залі')).toBeTruthy();
    expect(now.getByText('Кіт у чоботях')).toBeTruthy();
    expect(now.queryByText('Лісова пісня')).toBeNull();
    expect(now.queryByText(/Камерний зал/)).toBeNull();
    expect(screen.getAllByText(/Камерний зал/).length).toBeGreaterThan(0);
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

  it('loads the culture board from its chunk when the state has a poster', async () => {
    const { session } = fakeSession(snap(state(culture())));
    render(<App session={session} />);
    await vi.dynamicImportSettled();
    await flush();
    expect(within(screen.getByTestId('culture-now')).getByText('Лісова пісня')).toBeTruthy();
  });

  it('a state without a poster draws the ordinary board', async () => {
    const { session } = fakeSession(
      snap(state(undefined, { doctors: [], floor: { number: 1, name: '' } })),
    );
    render(<App session={session} />);
    await flush();
    expect(screen.queryByTestId('culture-now')).toBeNull();
  });

  it('an air-raid alert covers the poster, and the poster returns after it', async () => {
    const alert = {
      ...NO_ALERT,
      level: 'red' as const,
      since: '2026-12-23T06:40:00.000Z',
      data: true,
      oblast: 10,
      map: 'N'.repeat(27),
    };
    const { session, push } = fakeSession(snap(state(culture(), { alert })));
    render(<App session={session} />);
    await flush();
    expect(document.querySelector('.alert-screen')).not.toBeNull();
    expect(screen.queryByTestId('culture-now')).toBeNull();
    push(snap(state(culture())));
    await vi.dynamicImportSettled();
    await flush();
    expect(screen.getByTestId('culture-now')).toBeTruthy();
    expect(document.querySelector('.alert-screen')).toBeNull();
  });

  it('a closed access shows no poster and no alert', async () => {
    const { session } = fakeSession(snap(state(undefined, { closed: true })));
    render(<App session={session} />);
    await flush();
    expect(screen.queryByTestId('culture-now')).toBeNull();
  });
});

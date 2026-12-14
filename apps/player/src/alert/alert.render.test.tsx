// @vitest-environment jsdom
import { NO_ALERT, type PlayerAlert, type PlayerState } from '@medtablo/shared';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App.js';
import { shelterSize } from './AlertScreen.js';
import type { PlayerSession, SessionSnapshot } from '../session/session.js';

const MAP = 'NNNNNNNNNNNNNNNNNNNNNRNNNNN'; // index 21 (Kharkiv) = R
const T0 = '2026-12-06T10:00:00.000Z';
const uk = { code: 'uk', name: 'Українська', strings: {} };
const en = { code: 'en', name: 'English', strings: {} };
const de = {
  code: 'de',
  name: 'Deutsch',
  strings: {
    locale: 'de-DE',
    alarmTitle: 'ACHTUNG! LUFTALARM',
    red: 'ROTE GEFAHRENSTUFE',
    yellow: 'GELBE GEFAHRENSTUFE',
    go: 'BITTE BEGEBEN SIE SICH ZUM NÄCHSTEN SCHUTZRAUM',
    shelter: 'Nächster Schutzraum:',
  },
};

const alert = (over: Partial<PlayerAlert> = {}): PlayerAlert => ({
  ...NO_ALERT,
  level: 'red',
  since: '2026-12-06T09:55:00.000Z',
  data: true,
  oblast: 21,
  map: MAP,
  ...over,
});
const state = (
  a: PlayerAlert | undefined,
  over: Partial<PlayerState> = {},
  rotation: PlayerState['langRotation'] = { langs: ['uk'], seconds: 10 },
): PlayerState => ({
  serverTime: T0,
  organization: { name: 'Клініка', subtitle: '', logoUrl: null },
  floor: {
    number: 2,
    name: '',
    shelter: 'вул. Лікарняна, 1\nпідвал, вхід з двору',
    tr: { en: { shelter: 'Likarniana St, 1\nbasement, yard entrance' } },
  },
  look: { theme: 'blue', largeText: false },
  doctors: [
    {
      id: 'd1',
      floorNumber: 2,
      spec: 'Терапевт',
      name: 'Лікар 1',
      cabinet: '101',
      hours: ['08:00–14:00', '', '', '', ''],
      note: '',
      isOff: false,
    },
  ],
  languages: [uk, en, de],
  langRotation: rotation,
  ...(a ? { alert: a } : {}),
  ...over,
});

function mount(s: PlayerState, extra: Partial<SessionSnapshot> = {}) {
  let listener: ((x: SessionSnapshot) => void) | null = null;
  const snap = (st: PlayerState): SessionSnapshot => ({
    phase: 'board',
    code: null,
    state: st,
    offline: false,
    ...extra,
  });
  const session: PlayerSession = {
    start: vi.fn(),
    stop: vi.fn(),
    subscribe(l) {
      listener = l;
      l(snap(s));
      return () => (listener = null);
    },
  };
  render(<App session={session} />);
  return {
    push: (st: PlayerState, e: Partial<SessionSnapshot> = {}) =>
      act(() => listener?.({ ...snap(st), ...e })),
  };
}
const run = (s: number) => act(() => void vi.advanceTimersByTime(s * 1000));
const screenEl = () => document.querySelector('.alert-screen');

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'],
  });
  vi.setSystemTime(new Date(T0));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('alert screen', () => {
  it('red: the exact Ukrainian texts, the shelter of the floor, no schedule under it', () => {
    mount(state(alert()));
    expect(screenEl()?.getAttribute('data-alert')).toBe('red');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'УВАГА! ОГОЛОШЕНО ПОВІТРЯНУ ТРИВОГУ',
    );
    expect(screen.getByText('ЧЕРВОНИЙ РІВЕНЬ НЕБЕЗПЕКИ')).toBeTruthy();
    expect(screen.getByText('ПРОСИМО ПРОЙТИ ДО НАЙБЛИЖЧОГО УКРИТТЯ')).toBeTruthy();
    expect(screen.getByText('Найближче укриття:')).toBeTruthy();
    const addr = document.querySelector('.alert-address');
    expect(addr?.textContent).toBe('вул. Лікарняна, 1\nпідвал, вхід з двору');
    expect(screen.queryByRole('table')).toBeNull();
    expect(document.querySelector('.offline-badge')?.textContent ?? '').toBe('');
    expect(screen.queryByTestId('alert-test')).toBeNull();
  });

  it('yellow uses the yellow text and level', () => {
    mount(state(alert({ level: 'yellow' })));
    expect(screenEl()?.getAttribute('data-alert')).toBe('yellow');
    expect(screen.getByText('ЖОВТИЙ РІВЕНЬ НЕБЕЗПЕКИ')).toBeTruthy();
    expect(screen.queryByText('ЧЕРВОНИЙ РІВЕНЬ НЕБЕЗПЕКИ')).toBeNull();
  });

  it('shows the TEST mark in a test alert only', () => {
    const { push } = mount(state(alert({ source: 'test' })));
    expect(screen.getByTestId('alert-test').textContent).toBe('ТЕСТ');
    push(state(alert({ source: 'api' })));
    expect(screen.queryByTestId('alert-test')).toBeNull();
  });

  it('takes every enabled language in turn (texts and shelter translation, Ukrainian fallback per field)', () => {
    mount(state(alert(), {}, { langs: ['uk', 'en', 'de'], seconds: 10 }));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'УВАГА! ОГОЛОШЕНО ПОВІТРЯНУ ТРИВОГУ',
    );
    run(10);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('ATTENTION! AIR RAID ALERT');
    expect(screen.getByText('RED DANGER LEVEL')).toBeTruthy();
    expect(screen.getByText('PLEASE PROCEED TO THE NEAREST SHELTER')).toBeTruthy();
    expect(document.querySelector('.alert-address')?.textContent).toBe(
      'Likarniana St, 1\nbasement, yard entrance',
    );
    run(10);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('ACHTUNG! LUFTALARM');
    expect(screen.getByText('ROTE GEFAHRENSTUFE')).toBeTruthy();
    // German has no shelter translation: the Ukrainian address, marked as such
    const addr = document.querySelector('.alert-address')!;
    expect(addr.textContent).toBe('вул. Лікарняна, 1\nпідвал, вхід з двору');
    expect(addr.getAttribute('lang')).toBe('uk');
    expect(document.documentElement.lang).toBe('de');
  });

  it('announces once per episode in Ukrainian, not on every language switch', () => {
    mount(state(alert(), {}, { langs: ['uk', 'en'], seconds: 10 }));
    const live = document.querySelector('[role="alert"]')!;
    const before = live.textContent;
    run(10);
    expect(document.querySelector('[role="alert"]')).toBe(live);
    expect(live.textContent).toBe(before);
    expect(before).toContain('УВАГА! ОГОЛОШЕНО ПОВІТРЯНУ ТРИВОГУ');
  });

  it('a floor without a shelter address, and a screen for all floors, show the fallback (no invented address)', () => {
    const { push } = mount(state(alert(), { floor: { number: 2, name: '' } }));
    expect(screen.getByText('Адресу укриття уточніть у персоналу закладу')).toBeTruthy();
    expect(screen.queryByText('Найближче укриття:')).toBeNull();
    push(state(alert(), { floor: null }));
    expect(screen.getByText('Адресу укриття уточніть у персоналу закладу')).toBeTruthy();
    push(state(alert(), { floor: { number: 2, name: '', shelter: '  \n ' } }));
    expect(screen.getByText('Адресу укриття уточніть у персоналу закладу')).toBeTruthy();
  });

  describe('screen for all floors (R1.7): the shelters by floor', () => {
    const shelters = [
      { number: 1, shelter: '' },
      { number: 2, shelter: 'вул. Лікарняна, 1', tr: { en: { shelter: 'Likarniana St, 1' } } },
      { number: 3, shelter: 'Паркінг -1' },
    ];
    const items = () =>
      [...document.querySelectorAll('.alert-shelters li')].map((li) => li.textContent);

    it('lists every floor; an empty address says to ask the staff; the headline texts are as before', () => {
      mount(state(alert(), { floor: null, shelters }));
      expect(items()).toEqual([
        'Поверх 1: Уточніть у персоналу',
        'Поверх 2: вул. Лікарняна, 1',
        'Поверх 3: Паркінг -1',
      ]);
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
        'УВАГА! ОГОЛОШЕНО ПОВІТРЯНУ ТРИВОГУ',
      );
      expect(screen.getByText('ПРОСИМО ПРОЙТИ ДО НАЙБЛИЖЧОГО УКРИТТЯ')).toBeTruthy();
      expect(screen.queryByText('Адресу укриття уточніть у персоналу закладу')).toBeNull();
      expect(screen.queryByText('Найближче укриття:')).toBeNull();
    });

    it('speaks the language of the rotation, Ukrainian where a floor has no translation', () => {
      mount(state(alert(), { floor: null, shelters }, { langs: ['en'], seconds: 10 }));
      expect(items()).toEqual([
        'Floor 1: Ask the staff',
        'Floor 2: Likarniana St, 1',
        'Floor 3: Паркінг -1',
      ]);
    });

    it('a screen bound to a floor ignores the list and shows its own address as before', () => {
      mount(state(alert(), { shelters }));
      expect(document.querySelector('.alert-shelters')).toBeNull();
      expect(document.querySelector('.alert-address')?.textContent).toBe(
        'вул. Лікарняна, 1\nпідвал, вхід з двору',
      );
    });

    it('all-floors screen without the list keeps the one-line fallback', () => {
      mount(state(alert(), { floor: null }));
      expect(screen.getByText('Адресу укриття уточніть у персоналу закладу')).toBeTruthy();
    });

    it('ground and basement have their own words, other minus floors use U+2212', () => {
      mount(
        state(alert(), {
          floor: null,
          shelters: [
            { number: -2, shelter: 'А' },
            { number: -1, shelter: 'Б' },
            { number: 0, shelter: 'В' },
            { number: 1, shelter: 'Г' },
          ],
        }),
      );
      expect(items()).toEqual(['Поверх \u22122: А', 'Підвал: Б', 'Цокольний: В', 'Поверх 1: Г']);
    });

    describe('many floors with long addresses (needs layout: it is faked here)', () => {
      const protos: [string, PropertyDescriptor | undefined][] = [];
      const fake = (name: 'offsetHeight' | 'clientHeight', get: (el: HTMLElement) => number) => {
        protos.push([name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)]);
        Object.defineProperty(HTMLElement.prototype, name, {
          configurable: true,
          get(this: HTMLElement) {
            return get(this);
          },
        });
      };
      beforeEach(() => {
        // Every item is 100 px, the box is 460 px, 60 px of it are the time line and the counter.
        fake('offsetHeight', (el) =>
          el.tagName === 'LI'
            ? 100
            : el.tagName === 'UL'
              ? el.children.length * 100
              : el.tagName === 'P'
                ? 30
                : 0,
        );
        fake('clientHeight', (el) => (el.classList.contains('alert-shelterbox') ? 460 : 0));
      });
      afterEach(() => {
        for (const [name, d] of protos.splice(0))
          if (d) Object.defineProperty(HTMLElement.prototype, name, d);
          else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
      });

      it('18 floors, addresses up to 1000 characters: pages of what fits, every floor on exactly one page, in order', () => {
        const many = Array.from({ length: 18 }, (_, i) => ({
          number: i - 2,
          shelter: `Адреса ${i} ${'дуже довга '.repeat(i === 5 ? 90 : 8)}`.slice(0, 1000),
        }));
        mount(state(alert(), { floor: null, shelters: many }));
        const seen: string[] = [];
        expect(items()).toHaveLength(4);
        expect(screen.getByText('Сторінка 1 з 5')).toBeTruthy();
        expect(document.querySelector('.alert-shelters')?.getAttribute('data-size')).toBe('s');
        for (let p = 0; p < 5; p++) {
          seen.push(...items().map((x) => x ?? ''));
          run(10);
        }
        expect(seen).toHaveLength(18);
        expect(seen[0]).toContain('\u22122:');
        expect(seen[17]).toContain('Адреса 17');
        expect(seen.some((x) => x.includes('Адреса 5 '))).toBe(true);
      });

      it('fits on one page: no counter shown, nothing hidden', () => {
        mount(
          state(alert(), {
            floor: null,
            shelters: [
              { number: 1, shelter: 'А' },
              { number: 2, shelter: 'Б' },
            ],
          }),
        );
        expect(items()).toHaveLength(2);
        expect((document.querySelector('.alert-pager') as HTMLElement).style.visibility).toBe(
          'hidden',
        );
      });
    });
  });

  it('a held alert without data still shows the warning, with "no data" on the map', () => {
    mount(state(alert({ data: false, map: null })));
    expect(screenEl()?.getAttribute('data-alert')).toBe('red');
    const map = within(screenEl() as HTMLElement).getByRole('img');
    expect(map.getAttribute('aria-label')).toContain('Немає даних про тривоги');
    expect(document.querySelector('.amap-nodata')?.textContent).toBe('Немає даних про тривоги');
    // the held level still colours the own oblast
    expect(document.querySelector('[data-selected] ')).toBeTruthy();
  });

  it('a long unbroken address stays inside the screen (wraps, smaller font)', () => {
    mount(state(alert(), { floor: { number: 2, name: '', shelter: 'А'.repeat(500) } }));
    expect(document.querySelector('.alert-shelter')?.getAttribute('data-size')).toBe('s');
    expect(document.querySelector('.alert-address')?.textContent).toHaveLength(500);
  });
});

describe('clear screen and return to the schedule', () => {
  const cleared = (iso: string) => alert({ level: 'none', clearedAt: iso, since: null });

  it('shows ВІДБІЙ for 60 s after clearedAt by the corrected clock, then the schedule, with no new state', () => {
    mount(state(cleared('2026-12-06T09:59:30.000Z')));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('ВІДБІЙ ПОВІТРЯНОЇ ТРИВОГИ');
    expect(screen.getByText('Можна повертатися до черги на прийом')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    run(29);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('ВІДБІЙ ПОВІТРЯНОЇ ТРИВОГИ');
    run(2);
    expect(screenEl()).toBeNull();
    expect(screen.getByRole('table')).toBeTruthy();
  });

  it('uses the server clock: a TV running 40 s ahead still shows the clear screen the right time', () => {
    // device = T0, server = T0 - 40 s -> offset -40 s; cleared at T0 - 50 s by server time: 10 s elapsed
    mount(state(cleared('2026-12-06T09:59:10.000Z')), { clock: { offsetMs: -40_000 } });
    expect(screenEl()?.getAttribute('data-alert')).toBe('clear');
    run(49);
    expect(screenEl()?.getAttribute('data-alert')).toBe('clear');
    run(2);
    expect(screenEl()).toBeNull();
  });

  it('a TV 3 days ahead or 2 days behind: the clear window still counts 60 s from clearedAt by server time', () => {
    const DAY = 86_400_000;
    for (const offsetMs of [-3 * DAY, 2 * DAY]) {
      cleanup();
      vi.setSystemTime(Date.parse('2026-12-06T10:00:00Z') - offsetMs); // device clock
      mount(state(cleared('2026-12-06T09:59:50.000Z')), { clock: { offsetMs } });
      // server time is 10:00:00: 10 s of the 60 s have passed
      expect(screenEl()?.getAttribute('data-alert')).toBe('clear');
      run(49);
      expect(screenEl()?.getAttribute('data-alert')).toBe('clear');
      run(2);
      expect(screenEl()).toBeNull();
    }
  });

  it('a clock jump during the session (new offset arrives) moves the clear window with it', () => {
    const { push } = mount(state(cleared('2026-12-06T09:59:30.000Z')), { clock: { offsetMs: 0 } });
    expect(screenEl()?.getAttribute('data-alert')).toBe('clear');
    // the emulator clock jumps 3 days forward; the next answer teaches offset -3 days: still clear
    vi.setSystemTime(Date.now() + 3 * 86_400_000);
    push(state(cleared('2026-12-06T09:59:30.000Z')), { clock: { offsetMs: -3 * 86_400_000 } });
    expect(screenEl()?.getAttribute('data-alert')).toBe('clear');
  });

  it('a new alert during the clear window replaces it at once; a long-finished one shows the schedule', () => {
    const { push } = mount(state(cleared('2026-12-06T09:59:50.000Z')));
    expect(screenEl()?.getAttribute('data-alert')).toBe('clear');
    push(state(alert({ level: 'yellow' })));
    expect(screenEl()?.getAttribute('data-alert')).toBe('yellow');
    push(state(cleared('2026-12-06T09:00:00.000Z')));
    expect(screenEl()).toBeNull();
    expect(screen.getByRole('table')).toBeTruthy();
  });

  it('the test mark is on the clear screen of a test alert too', () => {
    mount(state({ ...cleared('2026-12-06T09:59:50.000Z'), source: 'test' }));
    expect(screen.getByTestId('alert-test')).toBeTruthy();
  });
});

describe('side map on the schedule', () => {
  it('shows the map column when a region is configured and names region and status for screen readers', () => {
    mount(state(alert({ level: 'none', since: null })));
    const side = document.querySelector('.bside')!;
    const img = within(side as HTMLElement).getByRole('img');
    expect(img.getAttribute('aria-label')).toBe(
      'Повітряні тривоги. Ваш регіон: Харківська — Тривога',
    );
    expect(side.querySelectorAll('path[data-status="R"]')).toHaveLength(1);
    expect(side.querySelector('.amap-nodata')).toBeNull();
    expect(screen.getByRole('table')).toBeTruthy();
  });

  it('no data: overlay text and every region unknown', () => {
    mount(state(alert({ level: 'none', data: false, map: null, since: null })));
    const side = document.querySelector('.bside')!;
    expect(side.querySelector('.amap-nodata')?.textContent).toBe('Немає даних про тривоги');
    expect(side.querySelectorAll('path[data-status="U"]').length).toBe(26);
  });

  it('no column without a region or without an alert block (schedule keeps full width)', () => {
    mount(state(alert({ level: 'none', oblast: null, map: null })));
    expect(document.querySelector('.bside')).toBeNull();
    cleanup();
    mount(state(undefined));
    expect(document.querySelector('.bside')).toBeNull();
  });

  it('English page names the region in English', () => {
    mount(state(alert({ level: 'none', since: null }), {}, { langs: ['en'], seconds: 10 }));
    expect(
      within(document.querySelector('.bside') as HTMLElement)
        .getByRole('img')
        .getAttribute('aria-label'),
    ).toBe('Air raid alerts. Your region: Kharkiv — Alert');
  });
});

describe('review fixes', () => {
  it('showMap=false hides the side column; a missing flag (older cache) keeps it', () => {
    mount(state(alert({ level: 'none', since: null, showMap: false })));
    expect(document.querySelector('.bside')).toBeNull();
    expect(document.querySelector('.bmid.with-side')).toBeNull();
    cleanup();
    const old: Partial<PlayerAlert> = alert({ level: 'none', since: null });
    delete old.showMap;
    mount(state(old as PlayerAlert));
    expect(document.querySelector('.bside')).toBeTruthy();
  });

  it('an offline board still says so over a (cached) alert screen', () => {
    mount(state(alert()), { offlineSince: Date.parse(T0) - 5 * 60_000 });
    expect(screenEl()).toBeTruthy();
    expect(document.querySelector('.offline-badge')?.textContent).toMatch(/Офлайн з/);
  });

  it('the clear screen has a status line for screen readers', () => {
    mount(state(alert({ level: 'none', since: null, clearedAt: '2026-12-06T09:59:50.000Z' })));
    expect(document.querySelector('.alert-clear [role="status"]')?.textContent).toBe(
      'ВІДБІЙ ПОВІТРЯНОЇ ТРИВОГИ',
    );
  });
});

describe('long addresses and announcements', () => {
  it('lines count as well as characters: 5 x 100 chars and a 500-char block get the smaller tiers', () => {
    expect(shelterSize('вул. Лікарняна, 1')).toBe('l');
    expect(shelterSize(Array(5).fill('а'.repeat(100)).join('\n'))).toBe('xs');
    expect(shelterSize(Array(6).fill('б'.repeat(40)).join('\n'))).toBe('s');
    expect(shelterSize('А'.repeat(500))).toBe('s');
  });
  it('German + a long multi-line address: tier set, headline in its own block above the address', () => {
    mount(
      state(
        alert(),
        { floor: { number: 2, name: '', shelter: Array(6).fill('в'.repeat(100)).join('\n') } },
        {
          langs: ['de'],
          seconds: 10,
        },
      ),
    );
    const head = document.querySelector('.alert-head')!;
    const box = document.querySelector('.alert-shelterbox')!;
    expect(head.textContent).toContain('ACHTUNG! LUFTALARM');
    expect(head.contains(box)).toBe(false);
    expect(box.querySelector('.alert-shelter')?.getAttribute('data-size')).toBe('xs');
  });
  it('the announcer is Ukrainian (lang=uk) and names the test', () => {
    mount(state(alert({ source: 'test' }), {}, { langs: ['en'], seconds: 10 }));
    const live = document.querySelector('[role="alert"]')!;
    expect(live.getAttribute('lang')).toBe('uk');
    expect(live.textContent).toContain('ТЕСТ');
    expect(live.textContent).toContain('УВАГА! ОГОЛОШЕНО ПОВІТРЯНУ ТРИВОГУ');
  });
});

describe('measured fit of the address box', () => {
  it('drops the time line first, then steps the font down until the box fits', () => {
    const sh = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
    const ch = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get() {
        return (this as HTMLElement).classList.contains('alert-shelterbox') ? 100 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get() {
        const el = this as HTMLElement;
        if (!el.classList.contains('alert-shelterbox')) return 0;
        const size = el.querySelector('.alert-shelter')?.getAttribute('data-size');
        const base = { l: 400, m: 300, s: 200, xs: 90 }[size ?? 'l'] ?? 0;
        return base + (el.querySelector('.alert-since') ? 20 : 0);
      },
    });
    try {
      mount(state(alert(), { floor: { number: 2, name: '', shelter: 'вул. Лікарняна, 1' } }));
      expect(document.querySelector('.alert-since')).toBeNull();
      expect(document.querySelector('.alert-shelter')?.getAttribute('data-size')).toBe('xs');
      expect(screen.getByText('Найближче укриття:')).toBeTruthy();
    } finally {
      if (sh) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', sh);
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollHeight;
      if (ch) Object.defineProperty(HTMLElement.prototype, 'clientHeight', ch);
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientHeight;
    }
  });
});

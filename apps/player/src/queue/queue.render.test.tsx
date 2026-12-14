// @vitest-environment jsdom
import type { PlayerState } from '@medtablo/shared';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App.js';
import type { PlayerSession, SessionSnapshot } from '../session/session.js';
import { MAX_SHOWN_CALLS, queueView, ticketsByDoctor } from './view.js';

type Q = NonNullable<PlayerState['queue']>;
const call = (i: number, cabinet = String(100 + i)) => ({ ticket: `A-${i}`, cabinet });
const queue = (calls: Q['calls'], ok = true): Q => ({
  ok,
  updatedAt: '2026-01-07T10:00:00Z',
  calls,
});

const doc = (i: number, cabinet = String(100 + i)) => ({
  id: `d${i}`,
  floorNumber: 1,
  spec: `Спец${i}`,
  name: `Лікар ${i}`,
  cabinet,
  hours: ['08:00–14:00', '', '', '', ''],
  note: '',
  isOff: false,
});
const state = (q: Q | undefined, over: Partial<PlayerState> = {}): PlayerState => ({
  serverTime: '2026-01-07T10:00:00.000Z',
  organization: { name: 'Клініка', subtitle: '', logoUrl: null },
  floor: { number: 1, name: '' },
  look: { theme: 'blue', largeText: false },
  doctors: [doc(1), doc(2, 'Каб. 12А'), doc(3)],
  languages: [],
  langRotation: { langs: ['uk'], seconds: 15 },
  ...(q ? { queue: q } : {}),
  ...over,
});
const snap = (s: PlayerState, over: Partial<SessionSnapshot> = {}): SessionSnapshot => ({
  phase: 'board',
  code: null,
  state: s,
  offline: false,
  source: 'network',
  ...over,
});
function mount(initial: SessionSnapshot) {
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
  render(<App session={session} />);
  return (s: SessionSnapshot) => act(() => listener?.(s));
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'],
  });
  vi.setSystemTime(new Date('2026-01-07T10:00:00Z'));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const strip = () => document.querySelector('.qstrip');

describe('queue strip and badge on the board', () => {
  it('no queue block in the state: nothing is drawn', () => {
    mount(snap(state(undefined)));
    expect(strip()).toBeNull();
    expect(document.querySelector('.qbadge')).toBeNull();
  });

  it('ok=false: no block and no badge', () => {
    mount(snap(state(queue([call(1)], false))));
    expect(strip()).toBeNull();
    expect(document.querySelector('.qbadge')).toBeNull();
  });

  it('ok with no calls: no strip', () => {
    mount(snap(state(queue([]))));
    expect(strip()).toBeNull();
  });

  it('one call: label, ticket, cabinet and a badge on the matching row', () => {
    mount(snap(state(queue([call(1)]))));
    const s = within(strip() as HTMLElement);
    expect(s.getByRole('heading', { name: 'Запрошуємо' })).toBeTruthy();
    expect(s.getByText('A-1')).toBeTruthy();
    expect(s.getByText('101')).toBeTruthy();
    expect(s.getByText('до кабінету')).toBeTruthy(); // the arrow is read as words
    const badges = document.querySelectorAll('.qbadge');
    expect(badges).toHaveLength(1);
    expect(badges[0]!.closest('tr')!.textContent).toContain('Лікар 1');
    expect(badges[0]!.textContent).toContain('A-1');
  });

  it('matches "Каб. 12А" (doctor) with "12A" (Latin A) from the queue system', () => {
    mount(snap(state(queue([{ ticket: 'B7', cabinet: '12A' }]))));
    const badge = document.querySelector('.qbadge')!;
    expect(badge.closest('tr')!.textContent).toContain('Лікар 2');
  });

  it('shows six calls and "+N" for the rest', () => {
    const calls = Array.from({ length: 9 }, (_, i) => call(i + 1));
    mount(snap(state(queue(calls))));
    expect(document.querySelectorAll('.qchip')).toHaveLength(MAX_SHOWN_CALLS);
    // Visible, localized, not a screen-reader-only text.
    const more = within(strip() as HTMLElement).getByText('ще 3');
    expect(more.className).toBe('qmore');
  });

  it('an all-floors screen: the badge works on any floor row', () => {
    const s = state(queue([call(3, '103'), call(9, '305')]), {
      floor: null,
      doctors: [
        { ...doc(1), floorNumber: 1 },
        { ...doc(3), floorNumber: 1 },
        { ...doc(9, '305'), floorNumber: 3 },
      ],
    });
    mount(snap(s));
    expect(document.querySelectorAll('.qbadge')).toHaveLength(2);
    expect(document.querySelectorAll('.qchip')).toHaveLength(2);
  });

  it('a cached state never shows calls', () => {
    mount(snap(state(queue([call(1)])), { source: 'cache', offlineSince: Date.now() - 60_000 }));
    expect(strip()).toBeNull();
    expect(document.querySelector('.qbadge')).toBeNull();
  });

  it('the network went away after a live answer: calls disappear, they would be stale', () => {
    const push = mount(snap(state(queue([call(1)]))));
    expect(strip()).not.toBeNull();
    push(snap(state(queue([call(1)])), { offline: true }));
    expect(strip()).toBeNull();
    push(snap(state(queue([call(1)])), { offlineSince: Date.now() }));
    expect(strip()).toBeNull();
  });

  it('is plain text: markup in a ticket is not interpreted, its direction is isolated in a bdi', () => {
    mount(snap(state(queue([{ ticket: '<img src=x onerror=alert(1)>', cabinet: '101' }]))));
    expect(document.querySelector('.qstrip img')).toBeNull();
    expect(within(strip() as HTMLElement).getByText('<img src=x onerror=alert(1)>').tagName).toBe(
      'BDI',
    );
  });

  it('a new call gets the calm highlight; the first paint does not', () => {
    const push = mount(snap(state(queue([call(1)]))));
    expect(document.querySelector('.qchip.fresh')).toBeNull();
    push(snap(state(queue([call(1), call(2)]))));
    const fresh = document.querySelectorAll('.qchip.fresh');
    expect(fresh).toHaveLength(1);
    expect(fresh[0]!.textContent).toContain('A-2');
  });

  it('the first call after an EMPTY queue is new (the strip was not mounted before)', () => {
    const push = mount(snap(state(queue([]))));
    expect(strip()).toBeNull();
    push(snap(state(queue([call(1)]))));
    expect(document.querySelectorAll('.qchip.fresh')).toHaveLength(1);
  });

  it('an outage does not make the old calls new when the queue comes back', () => {
    const push = mount(snap(state(queue([call(1)]))));
    push(snap(state(queue([call(1)], false))));
    expect(strip()).toBeNull();
    push(snap(state(queue([call(1)]))));
    expect(document.querySelector('.qchip.fresh')).toBeNull();
  });

  it('a language flip highlights nothing', () => {
    const q = queue([call(1)]);
    const withLangs = (code: string): PlayerState =>
      state(q, {
        languages: [
          { code: 'uk', name: 'Українська', strings: {} },
          { code: 'en', name: 'English', strings: {} },
        ],
        langRotation: { langs: ['uk', 'en'], seconds: 10 },
        serverTime: code,
      });
    mount(snap(withLangs('a')));
    expect(document.querySelector('.qchip.fresh')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(screen.getByRole('region', { name: 'Now calling' })).toBeTruthy();
    expect(document.querySelector('.qchip.fresh')).toBeNull();
  });

  it('the row badge is cut at 8 characters; the strip keeps the whole ticket', () => {
    mount(snap(state(queue([{ ticket: 'ABCDEFGHIJKLMNOP', cabinet: '101' }]))));
    expect(document.querySelector('.qbadge')!.textContent).toContain('ABCDEFG…');
    expect(within(strip() as HTMLElement).getByText('ABCDEFGHIJKLMNOP')).toBeTruthy();
  });

  it('English labels when the board rotates to English', () => {
    const s = state(queue([call(1)]), {
      languages: [{ code: 'en', name: 'English', strings: {} }],
      langRotation: { langs: ['en'], seconds: 15 },
    });
    mount(snap(s));
    expect(screen.getByRole('heading', { name: 'Now calling' })).toBeTruthy();
  });
});

describe('queueView / ticketsByDoctor', () => {
  it('first call wins when two are sent to one cabinet; empty cabinet never matches', () => {
    const q = queue([
      { ticket: 'X1', cabinet: '101' },
      { ticket: 'X2', cabinet: 'каб. 101' },
    ]);
    const m = ticketsByDoctor(q, [
      { id: 'a', cabinet: '101' },
      { id: 'b', cabinet: '' },
    ]);
    expect([...m]).toEqual([['a', 'X1']]);
    expect(queueView(queue([call(1)], false))).toBeNull();
  });
});

describe('"Черга недоступна" badge', () => {
  const badge = () => document.querySelector('.qdown');
  const alertOf = (level: 'red' | 'yellow' | 'none', clearedAt: string | null = null) => ({
    level,
    since: null,
    source: 'api' as const,
    data: true,
    oblast: 3,
    map: null,
    clearedAt,
    siren: false,
    sirenSeconds: 30,
    showMap: false,
  });

  it('shown while the queue block says ok=false', () => {
    mount(snap(state(queue([call(1)], false))));
    expect(badge()?.textContent).toBe('Черга недоступна');
  });
  it('absent when the queue is fine, absent from the state, or the state is not live', () => {
    mount(snap(state(queue([call(1)]))));
    expect(badge()).toBeNull();
    cleanup();
    mount(snap(state(undefined)));
    expect(badge()).toBeNull();
    cleanup();
    mount(snap(state(queue([], false)), { source: 'cache', offlineSince: Date.now() - 60_000 }));
    expect(badge()).toBeNull();
  });
  it('comes and goes with the answers', () => {
    const push = mount(snap(state(queue([call(1)]))));
    expect(badge()).toBeNull();
    push(snap(state(queue([], false))));
    expect(badge()).not.toBeNull();
    push(snap(state(queue([call(1)]))));
    expect(badge()).toBeNull();
  });
  it('never on the alert screen or the 60 s all-clear, nor on a closed access', () => {
    mount(snap(state(queue([], false), { alert: alertOf('red') })));
    expect(badge()).toBeNull();
    cleanup();
    mount(snap(state(queue([], false), { alert: alertOf('none', new Date().toISOString()) })));
    expect(badge()).toBeNull();
    cleanup();
    mount(snap(state(queue([], false), { closed: true })));
    expect(badge()).toBeNull();
  });
});

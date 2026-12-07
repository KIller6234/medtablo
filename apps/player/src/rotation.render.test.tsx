// @vitest-environment jsdom
import { localized, type PlayerState } from '@medtablo/shared';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import type { PlayerSession, SessionSnapshot } from './session/session.js';

const uk = { code: 'uk', name: 'Українська', strings: {} };
const en = { code: 'en', name: 'English', strings: {} };
const de = { code: 'de', name: 'Deutsch', strings: { doctor: 'Arzt', locale: 'de-DE' } };

const doctors = (n: number): PlayerState['doctors'] =>
  Array.from({ length: n }, (_, i) => ({
    id: `d${i}`,
    floorNumber: 1,
    spec: `Спец${i + 1}`,
    name: `Лікар ${i + 1}`,
    cabinet: String(100 + i),
    hours: ['08:00–14:00', '', '', '', ''],
    note: '',
    isOff: false,
  }));
const state = (
  rotation: PlayerState['langRotation'],
  n = 2,
  languages = [uk, en, de],
): PlayerState => ({
  serverTime: '2026-01-07T10:00:00.000Z',
  organization: { name: 'Клініка', subtitle: '', logoUrl: null },
  floor: { number: 2, name: '' },
  look: { theme: 'blue', largeText: false },
  doctors: doctors(n),
  languages,
  langRotation: rotation,
});
function mount(s: PlayerState, clock?: { offsetMs: number }, extra: Partial<SessionSnapshot> = {}) {
  let listener: ((x: SessionSnapshot) => void) | null = null;
  const snap = (st: PlayerState): SessionSnapshot => ({
    phase: 'board',
    code: null,
    state: st,
    offline: false,
    ...(clock ? { clock } : {}),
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
  const r = render(<App session={session} />);
  return { ...r, push: (st: PlayerState) => act(() => listener?.(snap(st))) };
}
const run = (s: number) => act(() => void vi.advanceTimersByTime(s * 1000));
const head = (name: string) => screen.queryByRole('columnheader', { name });

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'],
  });
  // 10:00:00Z is a multiple of 10, 15 and 20 s, so a cycle starts exactly now.
  vi.setSystemTime(new Date('2026-01-07T10:00:00Z'));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('board rotation', () => {
  it('shows the first language, switches every N seconds, wraps, and keeps html lang in step', () => {
    mount(state({ langs: ['uk', 'en'], seconds: 10 }));
    expect(head('Лікар')).toBeTruthy();
    expect(document.documentElement.lang).toBe('uk');
    run(9);
    expect(head('Лікар')).toBeTruthy();
    run(1);
    expect(head('Doctor')).toBeTruthy();
    expect(head('Лікар')).toBeNull();
    expect(document.documentElement.lang).toBe('en');
    expect(screen.getByText(/Wednesday/)).toBeTruthy();
    run(10);
    expect(head('Лікар')).toBeTruthy();
    expect(document.documentElement.lang).toBe('uk');
  });

  it('follows the chosen order and can skip Ukrainian (en first, en + de)', () => {
    mount(state({ langs: ['en', 'de'], seconds: 10 }));
    expect(head('Doctor')).toBeTruthy();
    run(10);
    expect(head('Arzt')).toBeTruthy();
    expect(screen.getByText(/Mittwoch/)).toBeTruthy();
    expect(document.documentElement.lang).toBe('de');
    expect(head('Лікар')).toBeNull();
  });

  it('the session clock wins over a stale serverTime in the state (cached or old state)', () => {
    // The state says 10:00:00 (uk slot) but the device is at 10:04:13 and the session measured
    // offset 0 from a fresh answer: the slot is the device's own (en), not shifted by the old state.
    vi.setSystemTime(new Date('2026-01-07T10:04:13Z'));
    mount(state({ langs: ['uk', 'en'], seconds: 10 }), { offsetMs: 0 });
    expect(head('Doctor')).toBeTruthy();
  });

  it('follows the SERVER clock: a device 4 min 13 s fast shows the same language as the server', () => {
    // The session measured the server 4 min 13 s behind this device: slot 0 (uk), not slot 25 (en).
    vi.setSystemTime(new Date('2026-01-07T10:04:13Z'));
    mount(state({ langs: ['uk', 'en'], seconds: 10 }), { offsetMs: -253_000 });
    expect(head('Лікар')).toBeTruthy();
    run(10);
    expect(head('Doctor')).toBeTruthy();
  });

  it('no clock yet (cold start from the cache): offset 0, the old serverTime of the state is ignored', () => {
    // The cached state says 10:00:00 (uk slot) and is hours old; the device is at 10:04:13 (en slot).
    vi.setSystemTime(new Date('2026-01-07T10:04:13Z'));
    const { container } = mount(state({ langs: ['uk', 'en'], seconds: 10 }), undefined, {
      source: 'cache',
      offlineSince: Date.now() - 3_600_000,
    });
    expect(head('Doctor')).toBeTruthy();
    expect(head('Лікар')).toBeNull();
    expect(container.querySelector('.offline-badge')?.textContent).toMatch(
      /^Offline since \d\d:\d\d$/,
    );
  });

  it('a single language is shown for good', () => {
    mount(state({ langs: ['en'], seconds: 10 }));
    run(600);
    expect(head('Doctor')).toBeTruthy();
    expect(document.documentElement.lang).toBe('en');
  });

  it('the text container carries the language too (lang on the stage), and doctor data stays uk', () => {
    const { container } = mount(state({ langs: ['en'], seconds: 10 }));
    expect(container.querySelector('.stage')!.getAttribute('lang')).toBe('en');
    // No translations of doctors yet: their Ukrainian text is marked as Ukrainian inside English.
    const name = screen.getByText('Лікар 1');
    expect(name.closest('[lang]')!.getAttribute('lang')).toBe('uk');
  });

  it('new settings from the server apply without a reload (slower interval, other order)', () => {
    const f = mount(state({ langs: ['uk', 'en'], seconds: 10 }));
    run(10);
    expect(head('Doctor')).toBeTruthy();
    f.push({
      ...state({ langs: ['uk', 'en'], seconds: 60 }),
      serverTime: new Date().toISOString(),
    });
    // The wall clock decides the slot: 10:00:10 is still inside the first (Ukrainian) minute.
    expect(head('Лікар')).toBeTruthy();
    run(49);
    expect(head('Лікар')).toBeTruthy();
    run(2);
    expect(head('Doctor')).toBeTruthy();
    f.push({ ...state({ langs: ['uk'], seconds: 60 }), serverTime: new Date().toISOString() });
    expect(head('Лікар')).toBeTruthy();
    run(300);
    expect(head('Лікар')).toBeTruthy();
  });

  it('a language with no data in the state is never shown (falls back to what is sent)', () => {
    mount(state({ langs: ['pl', 'en'], seconds: 10 }, 2, [uk, en]));
    expect(head('Doctor')).toBeTruthy();
    run(10);
    expect(head('Doctor')).toBeTruthy();
  });

  it('the page stays the same when the language changes', () => {
    mount(state({ langs: ['uk', 'en'], seconds: 15 }, 10));
    expect(screen.getByText('Сторінка 1 з 2')).toBeTruthy();
    run(10); // the page turns every 10 s
    expect(screen.getByText('Сторінка 2 з 2')).toBeTruthy();
    expect(screen.getByText('Лікар 8')).toBeTruthy();
    run(5); // at 15 s the language changes
    expect(screen.getByText('Page 2 of 2')).toBeTruthy();
    expect(screen.getByText('Лікар 8')).toBeTruthy();
    expect(screen.queryByText('Лікар 1')).toBeNull();
  });

  it('alternates a phase marker only while there is something to rotate (drives the fade)', () => {
    const many = mount(state({ langs: ['uk', 'en'], seconds: 10 }));
    const stage = () => many.container.querySelector('.stage') as HTMLElement;
    const a = stage().dataset.phase;
    expect(['0', '1']).toContain(a);
    run(10);
    expect(stage().dataset.phase).not.toBe(a);
    many.unmount();
    const one = mount(state({ langs: ['en'], seconds: 10 }));
    expect((one.container.querySelector('.stage') as HTMLElement).dataset.phase).toBeUndefined();
  });
});

describe('re-fit on a language switch (layout mocked: English rows are half as tall)', () => {
  afterEach(() => vi.restoreAllMocks());
  it('keeps the first row on screen: the page of that ROW, not the same page number', () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
        unobserve() {}
      },
    );
    const lang = (el: Element) => el.closest('.stage')?.getAttribute('lang');
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const row = this.tagName === 'TR' && this.parentElement?.tagName === 'TBODY';
      return { height: row ? (lang(this) === 'en' ? 50 : 100) : 0 } as DOMRect;
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(251);
    mount(state({ langs: ['uk', 'en'], seconds: 15 }, 10));
    expect(screen.getByText('Сторінка 1 з 5')).toBeTruthy(); // 2 rows per page
    run(10);
    expect(screen.getByText('Сторінка 2 з 5')).toBeTruthy();
    expect(screen.getByText('Лікар 3')).toBeTruthy(); // first row of the page: row 3
    run(5); // English: 5 rows per page, row 3 is on the FIRST page
    expect(screen.getByText('Page 1 of 2')).toBeTruthy();
    expect(screen.getByText('Лікар 3')).toBeTruthy();
    expect(screen.getByText('Лікар 1')).toBeTruthy();
    vi.unstubAllGlobals();
  });
});

describe('localized (content translations, 4.3 fills them)', () => {
  it('prefers the translation of the language, else Ukrainian, and says which language it is', () => {
    const tr = { en: { name: 'Ivanenko', spec: '' } };
    expect(localized(tr, 'en', 'name', 'Іваненко')).toEqual({ text: 'Ivanenko', lang: 'en' });
    expect(localized(tr, 'en', 'spec', 'Терапевт')).toEqual({ text: 'Терапевт', lang: 'uk' });
    expect(localized(tr, 'de', 'name', 'Іваненко')).toEqual({ text: 'Іваненко', lang: 'uk' });
    expect(localized(undefined, 'en', 'name', 'Іваненко')).toEqual({
      text: 'Іваненко',
      lang: 'uk',
    });
    expect(localized(tr, 'uk', 'name', 'Іваненко')).toEqual({ text: 'Іваненко', lang: 'uk' });
    expect(localized({ en: { name: '   ' } }, 'en', 'name', 'Х').text).toBe('Х');
  });
});

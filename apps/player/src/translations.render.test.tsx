// @vitest-environment jsdom
import type { PlayerState } from '@medtablo/shared';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import { localField } from './i18n.js';
import type { PlayerSession, SessionSnapshot } from './session/session.js';

const L = (code: string, name: string, strings: Record<string, string> = {}) => ({
  code,
  name,
  strings,
});
const langs = [L('uk', 'Українська'), L('en', 'English'), L('de', 'Deutsch', { doctor: 'Arzt' })];

const doc = (i: number, extra: Partial<PlayerState['doctors'][number]> = {}) => ({
  id: `d${i}`,
  floorNumber: 1,
  spec: `Спец${i}`,
  name: `Лікар ${i}`,
  cabinet: String(100 + i),
  hours: ['08:00–14:00', '', '', '', ''],
  note: '',
  isOff: false,
  ...extra,
});
const base = (over: Partial<PlayerState>): PlayerState => ({
  serverTime: '2026-01-07T10:00:00.000Z',
  organization: { name: 'Клініка', subtitle: 'Підзаголовок', logoUrl: null },
  floor: { number: 2, name: 'Хірургія' },
  look: { theme: 'blue', largeText: false },
  doctors: [doc(1)],
  languages: langs,
  langRotation: { langs: ['uk', 'en', 'de'], seconds: 10 },
  ...over,
});

function mount(s: PlayerState) {
  const snap: SessionSnapshot = { phase: 'board', code: null, state: s, offline: false };
  const session: PlayerSession = {
    start: vi.fn(),
    stop: vi.fn(),
    subscribe(l) {
      l(snap);
      return () => undefined;
    },
  };
  return render(<App session={session} />);
}
const run = (s: number) => act(() => void vi.advanceTimersByTime(s * 1000));
const langOf = (el: Element) => el.closest('[lang]')!.getAttribute('lang');

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'],
  });
  vi.setSystemTime(new Date('2026-01-07T10:00:00Z')); // slot 0 = uk
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const partial = base({
  organization: {
    name: 'Клініка',
    subtitle: 'Підзаголовок',
    logoUrl: null,
    tr: { de: { name: 'Klinik' }, en: { name: 'Clinic', subtitle: 'Subtitle' } },
  },
  floor: { number: 2, name: 'Хірургія', tr: { en: { name: 'Surgery' } } },
  doctors: [
    doc(1, {
      note: 'Прийом за записом',
      tr: {
        en: { spec: 'Surgeon', name: 'Ivan Petrenko', note: 'By appointment' },
        de: { spec: 'Chirurg' },
      },
    }),
    doc(2, { tr: { de: { name: 'Zwei' } } }),
    doc(3),
  ],
});

describe('board fields in the rotation language', () => {
  it('Ukrainian: base texts, no lang attributes on the fragments (the page is uk)', () => {
    const { container } = mount(partial);
    expect(screen.getByText('Лікар 1')).toBeTruthy();
    expect(screen.getByText('Клініка')).toBeTruthy();
    expect(container.querySelector('.bbody [lang]')).toBeNull();
    expect(container.querySelector('.bbody [dir]')).toBeNull();
  });

  it('English: every translated field, with the right lang', () => {
    mount(partial);
    run(10);
    const name = screen.getByText('Ivan Petrenko');
    expect(langOf(name)).toBe('en');
    expect(langOf(screen.getByText('Surgeon'))).toBe('en');
    expect(langOf(screen.getByText('By appointment'))).toBe('en');
    expect(langOf(screen.getByRole('heading', { level: 1 }))).toBe('en');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Clinic');
    expect(langOf(screen.getByText('Surgery'))).toBe('en');
    expect(screen.getByText('Subtitle')).toBeTruthy();
  });

  it('German with partial translations: per FIELD fallback to Ukrainian, marked lang="uk"', () => {
    const { container } = mount(partial);
    run(20);
    expect(document.documentElement.lang).toBe('de');
    // Doctor 1: spec translated, name and note fall back.
    expect(langOf(screen.getByText('Chirurg'))).toBe('de');
    expect(langOf(screen.getByText('Лікар 1'))).toBe('uk');
    const note = screen.getByText('Прийом за записом');
    expect(langOf(note)).toBe('uk');
    // Doctor 2: name translated, spec falls back.
    expect(langOf(screen.getByText('Zwei'))).toBe('de');
    expect(langOf(screen.getByText('Спец2'))).toBe('uk');
    // Doctor 3: nothing translated: all Ukrainian.
    expect(langOf(screen.getByText('Лікар 3'))).toBe('uk');
    // Organization: name translated, subtitle falls back, floor name falls back.
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Klinik');
    expect(langOf(screen.getByText('Підзаголовок'))).toBe('uk');
    expect(langOf(screen.getByText('Хірургія'))).toBe('uk');
    // Translated text gets dir="auto", the Ukrainian fallback does not.
    expect(screen.getByText('Chirurg').getAttribute('dir')).toBe('auto');
    // Every fragment that names its language also has dir="auto" (the uk fallback too).
    expect(screen.getByText('Лікар 3').closest('[lang]')!.getAttribute('dir')).toBe('auto');
    expect(note.getAttribute('dir') ?? note.closest('[dir]')!.getAttribute('dir')).toBe('auto');
    expect(container.querySelectorAll('.bbody th[scope=row]')).toHaveLength(3);
  });

  it('a note in a language different from its name cell says so (name uk, note de)', () => {
    mount(
      base({
        doctors: [doc(1, { note: 'Нотатка', tr: { de: { note: 'Notiz' } } })],
      }),
    );
    run(20);
    expect(langOf(screen.getByText('Лікар 1'))).toBe('uk');
    expect(screen.getByText('Notiz').getAttribute('lang')).toBe('de');
    expect(screen.getByText('Notiz').getAttribute('dir')).toBe('auto');
  });

  it('a note translated but empty in Ukrainian is shown (the localized note decides)', () => {
    mount(base({ doctors: [doc(1, { note: '', tr: { de: { note: 'Nur Deutsch' } } })] }));
    expect(screen.queryByText('Nur Deutsch')).toBeNull(); // Ukrainian slot: the localized note is empty
    run(20);
    expect(screen.getByText('Nur Deutsch').getAttribute('lang')).toBe('de');
  });

  it('a state without any tr (cached before 4.3d) shows Ukrainian in every language', () => {
    mount(base({}));
    run(10);
    expect(screen.getByText('Лікар 1')).toBeTruthy();
    expect(langOf(screen.getByText('Лікар 1'))).toBe('uk');
  });

  it('a blank translation counts as missing', () => {
    mount(base({ doctors: [doc(1, { tr: { en: { name: '   ' } } })] }));
    run(10);
    expect(screen.getByText('Лікар 1')).toBeTruthy();
  });
});

describe('localField (shared with the alert screen later)', () => {
  it('returns text, real language and attrs', () => {
    const tr: { de: { name?: string; subtitle?: string } } = { de: { name: 'Klinik' } };
    expect(localField('de', tr, 'name', 'Клініка')).toEqual({
      text: 'Klinik',
      lang: 'de',
      attrs: { dir: 'auto' },
    });
    expect(localField('de', tr, 'subtitle', 'Підзаголовок')).toEqual({
      text: 'Підзаголовок',
      lang: 'uk',
      attrs: { lang: 'uk', dir: 'auto' },
    });
    expect(localField('uk', tr, 'name', 'Клініка')).toEqual({
      text: 'Клініка',
      lang: 'uk',
      attrs: {},
    });
    expect(localField('en', undefined, 'name', 'X').attrs).toEqual({ lang: 'uk', dir: 'auto' });
  });
});

describe('re-fit when another language has much longer names', () => {
  it('keeps the first row of the page on screen and recounts the pages', () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
        unobserve() {}
      },
    );
    // A row is 50 px when its name is short, 100 px when the name (data-t of the hidden copy) is long.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const row = this.tagName === 'TR' && this.parentElement?.tagName === 'TBODY';
      if (!row) return { height: 0 } as DOMRect;
      const name = this.querySelector('.c-name .gen')?.getAttribute('data-t') ?? '';
      return { height: name.length > 20 ? 100 : 50 } as DOMRect;
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(251);
    const long = 'Dr. Maximilian-Alexander von Hohenzollern-Sigmaringen';
    const doctors = Array.from({ length: 10 }, (_, i) =>
      doc(i + 1, { name: `Л${i + 1}`, tr: { de: { name: `${long} ${i + 1}` } } }),
    );
    mount(base({ doctors, langRotation: { langs: ['uk', 'de'], seconds: 15 } }));
    expect(screen.getByText('Сторінка 1 з 2')).toBeTruthy(); // 5 short rows per page
    run(10);
    expect(screen.getByText('Сторінка 2 з 2')).toBeTruthy();
    expect(screen.getByText('Л6')).toBeTruthy(); // first row of page 2
    run(5); // German (page texts fall back to uk here): 2 rows per page, row 6 is on page 3
    expect(screen.getByText('Сторінка 3 з 5')).toBeTruthy();
    expect(screen.getByText(`${long} 6`)).toBeTruthy();
    run(15); // back to Ukrainian: no jump either
    expect(screen.getByText('Сторінка 2 з 2')).toBeTruthy();
  });
});

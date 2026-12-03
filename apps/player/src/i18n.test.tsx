// @vitest-environment jsdom
import { BUILTIN_STRINGS, type PlayerState } from '@medtablo/shared';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import { DEFAULT_I18N, i18nOf } from './i18n.js';
import type { PlayerSession, SessionSnapshot } from './session/session.js';

const state = (
  languages: PlayerState['languages'],
  floorNumber: number | null = 2,
): PlayerState => ({
  serverTime: '2026-01-07T10:00:00.000Z',
  organization: { name: 'Clinic', subtitle: '', logoUrl: null },
  floor: floorNumber === null ? null : { number: floorNumber, name: '' },
  look: { theme: 'blue', largeText: false },
  doctors: [
    {
      id: 'd1',
      floorNumber: 1,
      spec: 'Терапевт',
      name: 'Іваненко',
      cabinet: '5',
      hours: ['08:00–14:00', '', '', '', ''],
      note: '',
      isOff: false,
    },
    {
      id: 'd2',
      floorNumber: 1,
      spec: 'Хірург',
      name: 'Петренко',
      cabinet: '6',
      hours: ['', '', '', '', ''],
      note: '',
      isOff: true,
    },
  ],
  languages,
  langRotation: { langs: [languages[0]?.code ?? 'uk'], seconds: 15 },
});
const show = (s: PlayerState | SessionSnapshot) => {
  const snap: SessionSnapshot =
    'phase' in s ? s : { phase: 'board', code: null, state: s, offline: false };
  const session: PlayerSession = {
    start: vi.fn(),
    stop: vi.fn(),
    subscribe(l) {
      l(snap);
      return () => undefined;
    },
  };
  return render(<App session={session} />);
};

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'],
  });
  vi.setSystemTime(new Date('2026-01-07T10:00:00Z')); // Wednesday, 12:00 in Kyiv
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const uk = { code: 'uk', name: 'Українська', strings: {} };
const en = { code: 'en', name: 'English', strings: {} };

describe('current language', () => {
  it('is Ukrainian when the server sends no languages', () => {
    show(state([]));
    expect(screen.getByRole('columnheader', { name: 'Лікар' })).toBeTruthy();
    expect(screen.getByText(/2 поверх/)).toBeTruthy();
    expect(screen.getByText('Сторінка 1 з 1')).toBeTruthy();
    expect(screen.getByText(/середа, 7 січня/)).toBeTruthy();
    expect(document.documentElement.lang).toBe('uk');
  });

  it('draws the whole board in English when English is the first language', () => {
    show(state([en, uk]));
    for (const name of ['Doctor', 'Name', 'Room', 'Mon', 'Wed', 'Fri'])
      expect(screen.getByRole('columnheader', { name })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Wed' }).getAttribute('aria-current')).toBe(
      'date',
    );
    expect(screen.getByText(/Floor 2/)).toBeTruthy();
    expect(screen.getByText('Page 1 of 1')).toBeTruthy();
    expect(screen.getByText('No appointments')).toBeTruthy();
    expect(screen.getByText(/Wednesday/)).toBeTruthy();
    expect(screen.getByText(/7 January/)).toBeTruthy();
    expect(screen.queryByText('Лікар')).toBeNull();
    expect(document.documentElement.lang).toBe('en');
  });

  it('uses the all-floors texts for a screen without a floor', () => {
    show(state([en], null));
    expect(screen.getByText(/All floors/)).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Fl.' })).toBeTruthy();
  });

  it('shows a stored override and falls back to Ukrainian per missing key', () => {
    show(
      state([
        { code: 'de', name: 'Deutsch', strings: { doctor: 'Arzt', day3: 'Mi', locale: 'de-DE' } },
      ]),
    );
    expect(screen.getByRole('columnheader', { name: 'Arzt' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Mi' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'ПІБ' })).toBeTruthy(); // not translated -> uk
    expect(screen.getByText(/Mittwoch/)).toBeTruthy(); // date by Intl in de-DE
  });

  it('the pairing screen speaks Ukrainian (no state yet) and the first language after pairing', () => {
    const r = show({ phase: 'pairing', code: '012345', state: null, offline: false });
    expect(screen.getByText(/Підключити екран/)).toBeTruthy();
    r.unmount();
    expect(i18nOf(null)).toBe(DEFAULT_I18N);
  });

  it('survives a state cached before 4.1 (no languages field)', () => {
    const old = { ...state([]) } as Partial<PlayerState>;
    delete old.languages;
    show(old as PlayerState);
    expect(screen.getByRole('columnheader', { name: 'Лікар' })).toBeTruthy();
    expect(i18nOf(old as PlayerState).code).toBe('uk');
  });

  it('i18nOf takes the first language of the list', () => {
    const i = i18nOf(state([en, uk]));
    expect(i.code).toBe('en');
    expect(i.t('page', { p: 2, n: 5 })).toBe('Page 2 of 5');
    expect(i.days).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
    expect(i.strings).toEqual(BUILTIN_STRINGS.en);
  });
});

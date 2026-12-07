// @vitest-environment jsdom
import type { PlayerState } from '@medtablo/shared';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App.js';
import type { PlayerSession, SessionSnapshot } from '../session/session.js';
import type { WebAudio } from '../sound/audio.js';

vi.mock('../board/Board.js', () => ({
  Board: () => {
    throw new Error('render bug');
  },
}));

const state: PlayerState = {
  serverTime: new Date().toISOString(),
  organization: { name: 'Клініка', subtitle: '', logoUrl: null },
  floor: { number: 1, name: '' },
  look: { theme: 'blue', largeText: false },
  doctors: [],
  languages: [],
  langRotation: { langs: ['uk'], seconds: 15 },
  alert: {
    level: 'none',
    since: null,
    source: 'api',
    data: true,
    oblast: 10,
    map: null,
    clearedAt: null,
    siren: true,
    sirenSeconds: 30,
    showMap: true,
  },
};
const session: PlayerSession = {
  start: vi.fn(),
  stop: vi.fn(),
  subscribe(l) {
    const s: SessionSnapshot = {
      phase: 'board',
      code: null,
      state,
      offline: false,
      source: 'network',
    };
    l(s);
    return () => undefined;
  },
};
const lockedAudio = {
  play: vi.fn(),
  chime: vi.fn(),
  stop: vi.fn(),
  close: vi.fn(),
  locked: () => true,
  unlock: vi.fn(),
  onChange: () => () => undefined,
} as unknown as WebAudio;

const realUa = navigator.userAgent;
beforeEach(() => {
  Object.defineProperty(document, 'fullscreenEnabled', { value: true, configurable: true });
  document.documentElement.requestFullscreen = vi.fn(async () => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  Object.defineProperty(navigator, 'userAgent', { value: realUa, configurable: true });
  cleanup();
  vi.restoreAllMocks();
});

describe('App shell (8.1, 8.3)', () => {
  it('a Board render error shows the static message, starts recovery, the rest of the page lives', () => {
    const recover = vi.fn(() => () => undefined);
    render(<App session={session} makeAudio={() => lockedAudio} recover={recover} />);
    expect(screen.getByRole('alert').textContent).toBe('Помилка відображення, повторна спроба…');
    expect(recover).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'На весь екран' })).toBeTruthy();
  });
  it('after a page reload (a fresh mount) a still-blocked sound shows the hint again', () => {
    const first = render(
      <App session={session} makeAudio={() => lockedAudio} recover={() => () => undefined} />,
    );
    expect(screen.getByText(/Натисніть будь-де/)).toBeTruthy();
    first.unmount();
    render(<App session={session} makeAudio={() => lockedAudio} recover={() => () => undefined} />);
    expect(screen.getByText(/Натисніть будь-де/)).toBeTruthy();
    // the sound mark owns the strip: the F11 hint text steps aside, the button stays
    expect(screen.queryByText(/F11/)).toBeNull();
    expect(screen.getByRole('button', { name: 'На весь екран' })).toBeTruthy();
  });
  it('no sound mark and no fullscreen button inside the Android app', () => {
    Object.defineProperty(navigator, 'userAgent', { value: 'x MedTabloTV/1', configurable: true });
    render(<App session={session} makeAudio={() => lockedAudio} recover={() => () => undefined} />);
    expect(screen.queryByText(/Натисніть будь-де/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'На весь екран' })).toBeNull();
  });
});

describe('alert screen fallback (8.3)', () => {
  it('a failing AlertScreen still shows the real warning, in the level colour, and recovers', async () => {
    vi.doMock('../alert/AlertScreen.js', async (orig) => ({
      ...(await orig<object>()),
      AlertScreen: () => {
        throw new Error('alert bug');
      },
    }));
    vi.doMock('../board/Board.js', () => ({ Board: () => null }));
    vi.resetModules();
    const { App: Fresh } = await import('../App.js');
    const alertState: PlayerState = {
      ...state,
      alert: { ...state.alert!, level: 'red', since: new Date().toISOString() },
    };
    const sess: PlayerSession = {
      start: vi.fn(),
      stop: vi.fn(),
      subscribe(l) {
        l({ phase: 'board', code: null, state: alertState, offline: false, source: 'network' });
        return () => undefined;
      },
    };
    const recover = vi.fn(() => () => undefined);
    render(<Fresh session={sess} makeAudio={() => lockedAudio} recover={recover} />);
    expect(screen.getByText('УВАГА! ОГОЛОШЕНО ПОВІТРЯНУ ТРИВОГУ')).toBeTruthy();
    expect(screen.getByText('ЧЕРВОНИЙ РІВЕНЬ НЕБЕЗПЕКИ')).toBeTruthy();
    expect(document.querySelector('[data-alert="red"]')).toBeTruthy();
    expect(recover).toHaveBeenCalledTimes(1);
  });
});

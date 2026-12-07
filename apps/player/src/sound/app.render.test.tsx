// @vitest-environment jsdom
import type { PlayerAlert, PlayerState } from '@medtablo/shared';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App.js';
import type { PlayerSession, SessionSnapshot } from '../session/session.js';
import type { WebAudio } from './audio.js';

const alert = (over: Partial<PlayerAlert> = {}): PlayerAlert => ({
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
  ...over,
});
const state = (a: PlayerAlert): PlayerState => ({
  serverTime: new Date().toISOString(),
  organization: { name: 'Клініка', subtitle: '', logoUrl: null },
  floor: { number: 1, name: '' },
  look: { theme: 'blue', largeText: false },
  doctors: [],
  languages: [],
  langRotation: { langs: ['uk'], seconds: 15 },
  alert: a,
});
const snap = (a: PlayerAlert, source: 'network' | 'cache' = 'network'): SessionSnapshot => ({
  phase: 'board',
  code: null,
  state: state(a),
  offline: false,
  source,
});

function setup(locked: boolean) {
  let push!: (s: SessionSnapshot) => void;
  const session: PlayerSession = {
    start: vi.fn(),
    stop: vi.fn(),
    subscribe(l) {
      push = (s) => act(() => l(s));
      l(snap(alert()));
      return () => undefined;
    },
  };
  let isLocked = locked;
  const subs = new Set<() => void>();
  const audio = {
    play: vi.fn(),
    chime: vi.fn(),
    stop: vi.fn(),
    close: vi.fn(),
    locked: () => isLocked,
    unlock: () => {
      isLocked = false;
      subs.forEach((f) => f());
    },
    onChange: (f: () => void) => (subs.add(f), () => subs.delete(f)),
  } as unknown as WebAudio & { play: ReturnType<typeof vi.fn> };
  render(<App session={session} makeAudio={() => audio} />);
  return { push: (s: SessionSnapshot) => push(s), audio };
}

beforeEach(() =>
  vi.useFakeTimers({
    toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'],
  }),
);
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('the siren and the mark inside the board', () => {
  it('locked: the alert banner still appears, with the mark; a click hides the mark', () => {
    const { push, audio } = setup(true);
    expect(screen.getByText(/Натисніть будь-де/)).toBeTruthy();
    push(snap(alert({ level: 'red', since: new Date().toISOString() })));
    expect(screen.getAllByText(/ЧЕРВОНИЙ РІВЕНЬ НЕБЕЗПЕКИ/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Натисніть будь-де/)).toBeTruthy();
    expect(audio.play).toHaveBeenCalledTimes(1); // it asked; a locked context stays silent by itself
    act(() => void window.dispatchEvent(new Event('click')));
    expect(screen.queryByText(/Натисніть будь-де/)).toBeNull();
    expect(screen.getAllByText(/ЧЕРВОНИЙ РІВЕНЬ НЕБЕЗПЕКИ/).length).toBeGreaterThan(0);
  });

  it('an organization with no oblast configured never shows the mark (the siren cannot sound)', () => {
    const { push } = setup(true);
    push(snap(alert({ oblast: null })));
    expect(screen.queryByText(/Натисніть будь-де/)).toBeNull();
  });

  it('unlocked: no mark, the siren sounds for a live start', () => {
    const { push, audio } = setup(false);
    expect(screen.queryByText(/Натисніть будь-де/)).toBeNull();
    push(snap(alert({ level: 'yellow', since: new Date().toISOString() })));
    expect(audio.play).toHaveBeenCalledTimes(1);
  });

  it('a start that arrives from the cache never sounds', () => {
    const { push, audio } = setup(false);
    push(snap(alert({ level: 'red', since: new Date().toISOString() }), 'cache'));
    expect(audio.play).not.toHaveBeenCalled();
  });
});

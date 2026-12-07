// @vitest-environment jsdom
import type { PlayerState } from '@medtablo/shared';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import type { PlayerSession, SessionSnapshot } from './session/session.js';

const state = (over: Partial<PlayerState> = {}): PlayerState => ({
  serverTime: '2020-01-01T00:00:00.000Z', // old (cached) value: must never be used as "now"
  organization: { name: 'Лікарня', subtitle: '', logoUrl: null },
  floor: null,
  look: { theme: 'blue', largeText: false },
  doctors: [
    {
      id: 'd1',
      floorNumber: 1,
      spec: 'Т',
      name: 'Л',
      cabinet: '1',
      hours: ['08:00–14:00', '08:00–14:00', '08:00–14:00', '08:00–14:00', '08:00–14:00'],
      note: '',
      isOff: false,
    },
  ],
  languages: [],
  langRotation: { langs: ['uk'], seconds: 15 },
  ...over,
});

function mount(snap: Partial<SessionSnapshot>) {
  const session: PlayerSession = {
    start: vi.fn(),
    stop: vi.fn(),
    subscribe(l) {
      l({ phase: 'board', code: null, state: state(), offline: false, ...snap });
      return () => undefined;
    },
  };
  return render(<App session={session} />);
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'],
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('header clock follows the server-corrected instant (clinic zone)', () => {
  it('a TV 3 h 59 min fast (device 15:59 UTC, offsetMs -3h59m) shows server Kyiv time', () => {
    // server = 2026-01-07T10:00Z = 12:00 Kyiv Wednesday; device says 13:59Z.
    vi.setSystemTime(Date.parse('2026-01-07T13:59:00Z'));
    mount({ clock: { offsetMs: -(3 * 3600 + 59 * 60) * 1000 } });
    expect(screen.getByText('12:00')).toBeTruthy();
  });

  it('today highlight uses the corrected instant across midnight in Kyiv', () => {
    // Device Thursday 00:30 Kyiv (Wed 22:30Z), server says still Wednesday 23:50 Kyiv (21:50Z).
    vi.setSystemTime(Date.parse('2026-01-07T22:30:00Z'));
    mount({ clock: { offsetMs: -40 * 60_000 } });
    const head = screen.getByRole('columnheader', { name: 'Ср' });
    expect(head.getAttribute('aria-current')).toBe('date');
    expect(screen.getByText('23:50')).toBeTruthy();
  });

  it('highlight rolls over at Kyiv midnight without any other re-render', () => {
    vi.setSystemTime(Date.parse('2026-01-07T21:59:50Z')); // 23:59:50 Wed in Kyiv
    mount({});
    expect(screen.getByRole('columnheader', { name: 'Ср' }).getAttribute('aria-current')).toBe(
      'date',
    );
    act(() => {
      vi.advanceTimersByTime(11_000);
    });
    expect(screen.getByRole('columnheader', { name: 'Чт' }).getAttribute('aria-current')).toBe(
      'date',
    );
  });

  it('offline from the cache: local clock + last offset, never the cached serverTime', () => {
    vi.setSystemTime(Date.parse('2026-01-07T10:00:00Z'));
    mount({ offline: true, source: 'cache', clock: { offsetMs: 120_000 } });
    expect(screen.getByText('12:02')).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByText('12:03')).toBeTruthy();
  });

  it('a TV 3 days ahead / 2 days behind still shows server Kyiv time, date and today', () => {
    const DAY = 86_400_000;
    for (const offsetMs of [-3 * DAY, 2 * DAY]) {
      cleanup();
      // server = Wed 7 Jan 2026 10:00Z = 12:00 Kyiv
      vi.setSystemTime(Date.parse('2026-01-07T10:00:00Z') - offsetMs);
      mount({ clock: { offsetMs } });
      expect(screen.getByText('12:00')).toBeTruthy();
      expect(screen.getByText(/середа, 7 січня/)).toBeTruthy();
      expect(screen.getByRole('columnheader', { name: 'Ср' }).getAttribute('aria-current')).toBe(
        'date',
      );
    }
  });

  it('"Офлайн з HH:MM" is in server time, not the wrong device time', () => {
    const DAY = 86_400_000;
    const offsetMs = -3 * DAY;
    vi.setSystemTime(Date.parse('2026-01-07T10:00:00Z') - offsetMs);
    // went offline at server 09:41Z = 11:41 Kyiv; the device stamped its own (3 days ahead) moment
    mount({
      offline: true,
      offlineSince: Date.parse('2026-01-07T09:41:00Z') - offsetMs,
      clock: { offsetMs },
    });
    expect(screen.getByText(/11:41/)).toBeTruthy();
  });
});

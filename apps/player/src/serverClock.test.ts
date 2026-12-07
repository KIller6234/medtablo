import { afterEach, describe, expect, it, vi } from 'vitest';
import { serverNow, setClockOffset } from './serverClock.js';
import { browserNightlyDeps, kyivSeconds } from './sw/nightly.js';

afterEach(() => {
  setClockOffset(0);
  vi.useRealTimers();
});

describe('server clock outside React', () => {
  it('nightly reload window uses server time on a TV 3 days ahead', () => {
    vi.useFakeTimers();
    const DAY = 86_400_000;
    vi.setSystemTime(Date.parse('2026-01-10T01:00:00Z') + 3 * DAY); // device
    setClockOffset(-3 * DAY);
    expect(serverNow()).toBe(Date.parse('2026-01-10T01:00:00Z'));
    expect(kyivSeconds(browserNightlyDeps().now())).toBe(3 * 3600); // 03:00 Kyiv by the server
  });
});

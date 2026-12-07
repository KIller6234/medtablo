import type { PlayerAlert } from '@medtablo/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setClockOffset } from '../serverClock.js';
import { isQuiet, reportAlert } from './quiet.js';

const NOW = Date.parse('2026-01-05T10:00:00Z');
const alert = (over: Partial<PlayerAlert>): PlayerAlert => ({
  level: 'none',
  since: null,
  source: 'api',
  data: true,
  oblast: null,
  map: null,
  clearedAt: null,
  siren: true,
  sirenSeconds: 30,
  showMap: true,
  ...over,
});
afterEach(() => reportAlert(undefined));

describe('isQuiet (the nightly reload never hides a warning)', () => {
  it('quiet without an alert', () => {
    expect(isQuiet(NOW)).toBe(true);
    reportAlert(alert({}));
    expect(isQuiet(NOW)).toBe(true);
  });
  it('not quiet during an alert, yellow or red', () => {
    reportAlert(alert({ level: 'red' }));
    expect(isQuiet(NOW)).toBe(false);
    reportAlert(alert({ level: 'yellow' }));
    expect(isQuiet(NOW)).toBe(false);
  });
  it('not quiet during the 60 s clear screen, quiet after', () => {
    reportAlert(alert({ clearedAt: new Date(NOW - 30_000).toISOString() }));
    expect(isQuiet(NOW)).toBe(false);
    expect(isQuiet(NOW + 31_000)).toBe(true);
  });
  it('judges the clear screen by server time, not by a wrong device clock', () => {
    vi.useFakeTimers({ now: NOW - 3_600_000 }); // the device is an hour behind
    setClockOffset(3_600_000);
    reportAlert(alert({ clearedAt: new Date(NOW - 120_000).toISOString() }));
    expect(isQuiet()).toBe(true);
    setClockOffset(0);
    vi.useRealTimers();
  });
});

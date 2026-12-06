import type { PlayerAlert } from '@medtablo/shared';
import { afterEach, describe, expect, it } from 'vitest';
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
});

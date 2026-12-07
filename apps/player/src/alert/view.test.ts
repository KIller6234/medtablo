import { ALERT_CLEAR_DISPLAY_MS, NO_ALERT, type PlayerAlert } from '@medtablo/shared';
import { describe, expect, it } from 'vitest';
import { alertView, clearEndsIn } from './view.js';

const T0 = Date.parse('2026-12-06T10:00:00Z');
const a = (over: Partial<PlayerAlert> = {}): PlayerAlert => ({ ...NO_ALERT, ...over });

describe('alertView', () => {
  it('none without an alert block or with a quiet one', () => {
    expect(alertView(undefined, T0)).toBe('none');
    expect(alertView(a(), T0)).toBe('none');
  });
  it('a running alert is the warning, whatever the data flag or the clear time', () => {
    expect(alertView(a({ level: 'red', data: true }), T0)).toBe('alarm');
    expect(
      alertView(a({ level: 'yellow', data: false, clearedAt: new Date(T0).toISOString() }), T0),
    ).toBe('alarm');
  });
  it('clear screen for 60 s after the end by the given clock, then the schedule', () => {
    const al = a({ clearedAt: new Date(T0).toISOString() });
    expect(alertView(al, T0)).toBe('clear');
    expect(alertView(al, T0 + ALERT_CLEAR_DISPLAY_MS - 1)).toBe('clear');
    expect(alertView(al, T0 + ALERT_CLEAR_DISPLAY_MS)).toBe('none');
    expect(clearEndsIn(al, T0 + 20_000)).toBe(40_000);
    expect(clearEndsIn(al, T0 + 61_000)).toBeNull();
  });
  it('a clock that is a little behind still shows it, a far-future clearedAt does not', () => {
    expect(alertView(a({ clearedAt: new Date(T0 + 3_000).toISOString() }), T0)).toBe('clear');
    expect(alertView(a({ clearedAt: new Date(T0 + 3_600_000).toISOString() }), T0)).toBe('none');
    expect(alertView(a({ clearedAt: 'garbage' }), T0)).toBe('none');
  });
});

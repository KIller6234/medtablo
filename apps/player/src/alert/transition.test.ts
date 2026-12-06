import { NO_ALERT, type PlayerAlert } from '@medtablo/shared';
import { describe, expect, it } from 'vitest';
import { alertTransition } from './transition.js';

const a = (over: Partial<PlayerAlert> = {}): PlayerAlert => ({ ...NO_ALERT, ...over });

describe('alertTransition', () => {
  it('no baseline (first live state, or a page opened in the middle of an alert) is never a start', () => {
    expect(alertTransition(undefined, a({ level: 'red' }))).toBeNull();
    expect(alertTransition(a({ level: 'red' }), undefined)).toBeNull();
  });
  it('none -> alert is a start; yellow -> red an escalation; same level nothing', () => {
    expect(alertTransition(a(), a({ level: 'yellow' }))?.kind).toBe('start');
    expect(alertTransition(a({ level: 'yellow' }), a({ level: 'red' }))?.kind).toBe('escalate');
    expect(alertTransition(a({ level: 'red' }), a({ level: 'yellow' }))).toBeNull();
    expect(alertTransition(a({ level: 'red' }), a({ level: 'red', map: null }))).toBeNull();
  });
  it('an end tells a real clear from an abrupt one (no new clearedAt: a server restart)', () => {
    const real = alertTransition(a({ level: 'red' }), a({ clearedAt: '2026-12-06T10:00:00Z' }));
    expect(real).toMatchObject({ kind: 'end', abrupt: false });
    const abrupt = alertTransition(a({ level: 'red' }), a());
    expect(abrupt).toMatchObject({ kind: 'end', abrupt: true });
  });
});

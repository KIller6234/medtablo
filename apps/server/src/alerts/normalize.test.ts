import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  BadSnapshotError,
  MAX_ALERTS_PER_ENTRY,
  MAX_ENTRIES,
  normalizeAlerts,
} from './normalize.js';

const entry = (alerts: unknown[]): unknown => ({ regionId: '1', activeAlerts: alerts });
const alert = (over: Record<string, unknown> = {}): unknown => ({
  regionId: '47',
  type: 'AIR',
  activeAlertLevels: [{ alertLevel: 'Red', reason: '', createdAt: 'x' }],
  ...over,
});

describe('normalizeAlerts', () => {
  it('flattens every activeAlerts item, keeping the alert region and the level words', () => {
    const s = normalizeAlerts([entry([alert(), alert({ regionId: '351', type: 'ARTILLERY' })])]);
    expect(s.entries).toBe(1);
    expect(s.alerts).toEqual([
      { regionId: '47', type: 'AIR', levels: ['Red'] },
      { regionId: '351', type: 'ARTILLERY', levels: ['Red'] },
    ]);
  });
  it('[] is a valid "no alerts"; an entry with no alerts is fine', () => {
    expect(normalizeAlerts([])).toEqual({ alerts: [], entries: 0, skipped: 0 });
    expect(normalizeAlerts([entry([])]).alerts).toEqual([]);
  });
  it('parses the committed real-shape fixture', () => {
    const j = JSON.parse(
      readFileSync(new URL('./fixtures/alerts.sample.json', import.meta.url), 'utf8'),
    );
    const s = normalizeAlerts(j);
    expect(s.entries).toBe(j.length);
    expect(s.alerts.length).toBeGreaterThan(j.length);
  });
  it('a level without alertLevel text is skipped, not fatal', () => {
    const s = normalizeAlerts([
      entry([alert({ activeAlertLevels: [{}, 5, { alertLevel: 'Yellow' }] })]),
    ]);
    expect(s.alerts[0]!.levels).toEqual(['Yellow']);
  });
  it.each([
    ['an object', {}],
    ['a string', 'x'],
    ['null', null],
    ['only entries that are not objects', [5]],
    ['only an entry without activeAlerts', [{ regionId: '1' }]],
    ['only an alert with a numeric regionId', [entry([alert({ regionId: 7 })])]],
    ['only alerts without a levels array', [entry([alert({ activeAlertLevels: 'Red' })])]],
    ['too many entries', Array.from({ length: MAX_ENTRIES + 1 }, () => entry([]))],
  ])('rejects %s (a changed format is never "no alerts")', (_n, body) => {
    expect(() => normalizeAlerts(body)).toThrow(BadSnapshotError);
  });

  it('skips and counts a malformed entry or alert, keeping the good ones', () => {
    const s = normalizeAlerts([
      5,
      { regionId: '2' },
      entry([alert({ regionId: 7 }), alert({ type: undefined }), null, alert()]),
      entry([alert({ activeAlertLevels: 'Red' })]),
    ]);
    expect(s.alerts).toEqual([{ regionId: '47', type: 'AIR', levels: ['Red'] }]);
    expect(s.skipped).toBe(6);
  });

  it.each([
    ['a 1 MB id', { regionId: '1'.repeat(1_000_000) }],
    ['a non-digit id', { regionId: 'abc' }],
    ['a __proto__ type', { type: '__proto__' }],
    ['a long type', { type: 'A'.repeat(33) }],
    ['a type with markup', { type: '<script>' }],
  ])('skips %s', (_n, over) => {
    const s = normalizeAlerts([entry([alert(over), alert()])]);
    expect(s.alerts).toHaveLength(1);
    expect(s.skipped).toBe(1);
  });

  it('bounds level words, and keeps the first 32 alerts of an oversized entry', () => {
    const s = normalizeAlerts([
      entry(Array.from({ length: MAX_ALERTS_PER_ENTRY + 3 }, () => alert())),
      entry([alert({ activeAlertLevels: [{ alertLevel: 'R'.repeat(99) }] })]),
    ]);
    expect(s.alerts).toHaveLength(MAX_ALERTS_PER_ENTRY + 1);
    expect(s.skipped).toBe(3);
    expect(s.alerts.at(-1)!.levels).toEqual([]);
  });
});

describe('normalizeAlerts: the provider start time (R2.2)', () => {
  const lv = (createdAt: unknown, alertLevel = 'Red') => ({ alertLevel, reason: '', createdAt });
  const at = (iso: string) => Date.parse(iso);

  it('startedAt is the earliest valid createdAt of the alert levels', () => {
    const s = normalizeAlerts([
      entry([
        alert({
          activeAlertLevels: [
            lv('2026-12-06T19:08:28.834459Z'),
            lv('2026-12-06T18:55:00Z', 'Yellow'),
          ],
        }),
      ]),
    ]);
    expect(s.alerts[0]!.startedAt).toBe(at('2026-12-06T18:55:00Z'));
  });

  it('falls back to the alert lastUpdate when no level has a usable createdAt', () => {
    const s = normalizeAlerts([
      entry([
        alert({ lastUpdate: '2026-12-06T19:00:00Z', activeAlertLevels: [lv('garbage'), lv(5)] }),
      ]),
    ]);
    expect(s.alerts[0]!.startedAt).toBe(at('2026-12-06T19:00:00Z'));
  });

  it.each([
    ['no time at all', { activeAlertLevels: [lv(undefined)] }],
    ['not a date', { lastUpdate: 'soon', activeAlertLevels: [lv('yesterday')] }],
    ['a number', { lastUpdate: 1765000000000, activeAlertLevels: [lv(1765000000000)] }],
    ['before 2020', { activeAlertLevels: [lv('1970-01-01T00:00:00Z')] }],
    ['an empty string', { lastUpdate: '', activeAlertLevels: [lv('')] }],
    ['a time without a zone', { activeAlertLevels: [lv('2026-12-06T10:00:00')] }],
    ['a date only', { activeAlertLevels: [lv('2026-12-06')] }],
  ])('startedAt is absent for %s (the alert itself is still read)', (_n, over) => {
    const s = normalizeAlerts([entry([alert(over)])]);
    expect(s.alerts).toHaveLength(1);
    expect(s.alerts[0]).not.toHaveProperty('startedAt');
  });

  it('a zone offset is understood (+02:00) as well as Z', () => {
    const s = normalizeAlerts([
      entry([alert({ activeAlertLevels: [lv('2026-12-06T12:00:00+02:00')] })]),
    ]);
    expect(s.alerts[0]!.startedAt).toBe(at('2026-12-06T10:00:00Z'));
  });

  it('a bad level time does not discard a good one', () => {
    const s = normalizeAlerts([
      entry([alert({ activeAlertLevels: [lv('nope'), lv('2026-12-06T10:00:00Z')] })]),
    ]);
    expect(s.alerts[0]!.startedAt).toBe(at('2026-12-06T10:00:00Z'));
  });

  it('the real-shape fixture carries provider times', () => {
    const j = JSON.parse(
      readFileSync(new URL('./fixtures/alerts.sample.json', import.meta.url), 'utf8'),
    );
    const district = normalizeAlerts(j).alerts.find(
      (a) => a.regionId === '122' && a.type === 'AIR',
    );
    expect(district?.startedAt).toBe(at('2026-12-06T19:08:28.834Z'));
  });
});

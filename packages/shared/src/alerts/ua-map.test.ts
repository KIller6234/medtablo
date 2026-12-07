import { describe, expect, it } from 'vitest';
import { ALERT_OBLASTS, OBLAST_COUNT } from './level.js';
import { UA_MAP_PATHS } from './ua-map-data.js';
import {
  ALERT_OBLASTS_EN,
  OBLAST_PATH_IDS,
  buildMapModel,
  oblastMapStatus,
  oblastName,
} from './ua-map.js';

const map = (over: Record<number, string> = {}): string =>
  Array.from({ length: OBLAST_COUNT }, (_, i) => over[i] ?? 'N').join('');

describe('map data', () => {
  it('maps every oblast but Sevastopol to a path, and the lists have one entry per oblast', () => {
    expect(OBLAST_PATH_IDS).toHaveLength(OBLAST_COUNT);
    expect(ALERT_OBLASTS_EN).toHaveLength(OBLAST_COUNT);
    OBLAST_PATH_IDS.forEach((id, i) => {
      if (i === 18) expect(id).toBeNull();
      else expect(UA_MAP_PATHS[id!], `${i} ${ALERT_OBLASTS[i]}`).toMatch(/^M-?\d+ -?\d+l.+z$/);
    });
  });
  it('is small enough for the board bundle', () => {
    expect(JSON.stringify(UA_MAP_PATHS).length).toBeLessThan(25_000);
  });
});

describe('buildMapModel', () => {
  it('colours regions from the string and marks the selected oblast', () => {
    const m = buildMapModel({ map: map({ 21: 'R', 19: 'P', 13: 'Y' }), oblast: 21 });
    expect(m.hasData).toBe(true);
    expect(m.regions).toHaveLength(26);
    const by = (i: number) => m.regions.find((r) => r.index === i)!;
    expect([by(21).status, by(19).status, by(13).status, by(2).status]).toEqual([
      'R',
      'P',
      'Y',
      'N',
    ]);
    expect(m.regions.filter((r) => r.selected).map((r) => r.index)).toEqual([21]);
    expect(m.selected).toMatchObject({ index: 21, status: 'R' });
  });
  it('U in the string is "no data" for that slot (Crimea, Sevastopol)', () => {
    const m = buildMapModel({ map: map({ 0: 'U', 18: 'U', 3: 'R' }), oblast: 3 });
    const by = (i: number) => m.regions.find((r) => r.index === i)!;
    expect([by(0).status, by(3).status, by(2).status]).toEqual(['U', 'R', 'N']);
    expect(m.hasData).toBe(true);
  });
  it('no data: every region is unknown, the held level still colours the selected oblast', () => {
    const none = buildMapModel({ map: null, oblast: 21 });
    expect(none.hasData).toBe(false);
    expect(new Set(none.regions.map((r) => r.status))).toEqual(new Set(['U']));
    const held = buildMapModel({ map: null, oblast: 21, level: 'red', source: 'api' });
    expect(held.selected?.status).toBe('R');
    expect(held.regions.filter((r) => r.status === 'R')).toHaveLength(1);
  });
  it('test mode colours the selected oblast with the test level over the API map', () => {
    const m = buildMapModel({ map: map(), oblast: 3, level: 'yellow', source: 'test' });
    expect(m.selected?.status).toBe('Y');
    expect(
      buildMapModel({ map: map(), oblast: 3, level: 'yellow', source: 'api' }).selected?.status,
    ).toBe('N');
  });
  it('Sevastopol is drawn on the Crimea outline: the worse of the two statuses', () => {
    expect(oblastMapStatus(map({ 18: 'R' }), 0)).toBe('R');
    expect(oblastMapStatus(map({ 0: 'Y', 18: 'P' }), 0)).toBe('Y');
    expect(oblastMapStatus(map(), 0)).toBe('N');
    const m = buildMapModel({ map: map({ 18: 'Y' }), oblast: 18 });
    expect(m.selected).toMatchObject({ index: 0, status: 'Y' });
  });
  it('ignores an out-of-range oblast', () => {
    expect(buildMapModel({ map: map(), oblast: 40 }).selected).toBeNull();
    expect(buildMapModel({ map: map(), oblast: null }).selected).toBeNull();
  });
});

describe('oblastName', () => {
  it('English for en, Ukrainian otherwise', () => {
    expect(oblastName(21, 'en')).toBe('Kharkiv');
    expect(oblastName(21, 'uk')).toBe('Харківська');
    expect(oblastName(21, 'de')).toBe('Харківська');
  });
});

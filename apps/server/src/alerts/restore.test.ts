import {
  ALERT_OBLAST_REGION_IDS,
  DEFAULT_ALERT_SETTINGS,
  type AlertSettings,
} from '@medtablo/shared';
import { describe, expect, it } from 'vitest';
import { REGIONS } from './regions/regions.js';
import { baselineOf, keyOf, selectedRegion, sinceOf, watchedRegionIds } from './restore.js';
import type { RestoredRegion } from './state-keeper.js';

const KHARKIV = 21;
const LVIV = 13;
const cfg = (over: Partial<AlertSettings> = {}): AlertSettings => ({
  ...DEFAULT_ALERT_SETTINGS,
  oblast: KHARKIV,
  ...over,
});
const id = (slot: number) => ALERT_OBLAST_REGION_IDS[slot]!;
const row = (
  regionId: string,
  status: RestoredRegion['status'],
  startedAt = 1000,
): [string, RestoredRegion] => [regionId, { regionId, status, startedAt }];
const districts = REGIONS.children(id(KHARKIV)).filter((c) => REGIONS.get(c)?.type === 'District');

describe('keyOf / sinceOf', () => {
  it('keyOf changes with any setting that decides the level', () => {
    const base = keyOf(cfg());
    expect(keyOf(cfg({ oblast: LVIV }))).not.toBe(base);
    expect(keyOf(cfg({ regionId: districts[0]! }))).not.toBe(base);
    expect(keyOf(cfg({ partialAsYellow: false }))).not.toBe(base);
    expect(keyOf(cfg({ siren: false }))).toBe(base);
  });
  it('sinceOf: the provider time, never later than now; unknown = now', () => {
    expect(sinceOf(100, 500)).toBe(100);
    expect(sinceOf(900, 500)).toBe(500);
    expect(sinceOf(null, 500)).toBe(500);
  });
});

describe('watchedRegionIds / selectedRegion', () => {
  it('an oblast and its valid district; a district of another oblast is ignored; no oblast = nothing', () => {
    const foreign = REGIONS.children(id(LVIV)).find((c) => REGIONS.get(c)?.type === 'District')!;
    expect(watchedRegionIds([cfg({ regionId: districts[0]! })]).sort()).toEqual(
      [id(KHARKIV), districts[0]!].sort(),
    );
    expect(selectedRegion(cfg({ regionId: foreign }))).toBeNull();
    expect(watchedRegionIds([cfg({ regionId: foreign })])).toEqual([id(KHARKIV)]);
    expect(watchedRegionIds([cfg({ oblast: null })])).toEqual([]);
    expect(watchedRegionIds([])).toEqual([]);
  });
  it('clinics of one oblast share one id', () => {
    expect(watchedRegionIds([cfg(), cfg({ partialAsYellow: false })])).toEqual([id(KHARKIV)]);
  });
  it('slots the provider does not cover (Crimea, Sevastopol) are not watched', () => {
    expect(watchedRegionIds([cfg({ oblast: 18 })])).toEqual([]);
  });
});

describe('baselineOf', () => {
  it('an oblast row gives its level and start time', () => {
    expect(baselineOf(cfg(), new Map([row(id(KHARKIV), 'R', 42)]))).toEqual({
      level: 'red',
      startedAt: 42,
      regionId: null,
    });
  });
  it('partial: yellow with partialAsYellow, nothing without', () => {
    const m = new Map([row(id(KHARKIV), 'P')]);
    expect(baselineOf(cfg(), m)?.level).toBe('yellow');
    expect(baselineOf(cfg({ partialAsYellow: false }), m)).toBeNull();
  });
  it('a selected district decides; an oblast-wide alert is inherited by an unstored district', () => {
    const d = districts[0]!;
    expect(
      baselineOf(cfg({ regionId: d }), new Map([row(id(KHARKIV), 'P'), row(d, 'R')]))?.level,
    ).toBe('red');
    expect(baselineOf(cfg({ regionId: d }), new Map([row(id(KHARKIV), 'P')]))).toBeNull();
    expect(baselineOf(cfg({ regionId: d }), new Map([row(id(KHARKIV), 'Y', 7)]))).toMatchObject({
      level: 'yellow',
      startedAt: 7,
    });
  });
  it('another oblast, no oblast, no rows: nothing', () => {
    expect(baselineOf(cfg({ oblast: LVIV }), new Map([row(id(KHARKIV), 'R')]))).toBeNull();
    expect(baselineOf(cfg({ oblast: null }), new Map([row(id(KHARKIV), 'R')]))).toBeNull();
    expect(baselineOf(cfg(), new Map())).toBeNull();
  });
});

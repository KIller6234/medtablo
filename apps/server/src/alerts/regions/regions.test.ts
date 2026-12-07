import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ALERT_OBLASTS, ALERT_OBLAST_REGION_IDS, OBLAST_COUNT } from '@medtablo/shared';
import {
  EXCLUDED_REGION_IDS,
  REGIONS,
  buildRegionIndex,
  listForOblast,
  oblastRegionId,
  regionBelongsToOblast,
  slotOfOblastId,
  type RegionRecord,
} from './regions.js';
import {
  diffRegions,
  flattenRegions,
  serialize,
  validateRegions,
} from '../../../scripts/refresh-ua-regions.mjs';

describe('shipped ua-regions.json', () => {
  it('has the 1606 unique ids of the provider snapshot (30 top-level, 122 districts, 1454 communities)', () => {
    const all = REGIONS.all();
    expect(all).toHaveLength(1606);
    expect(new Set(all.map((r) => r.id)).size).toBe(1606);
    const states = all.filter((r) => r.type === 'State');
    const districts = all.filter((r) => r.type === 'District');
    const communities = all.filter((r) => r.type === 'Community');
    // the three city-communities are listed as State by the provider but are communities for us
    expect(states).toHaveLength(27);
    expect(districts).toHaveLength(122);
    expect(communities).toHaveLength(1457);
  });

  it('every oblast slot with an id exists as a State; only slot 18 has none', () => {
    ALERT_OBLAST_REGION_IDS.forEach((id, slot) => {
      if (id === null) {
        expect(slot).toBe(18);
        return;
      }
      expect(REGIONS.get(id)?.type, `slot ${slot}`).toBe('State');
    });
  });

  it('the Ukrainian names of ALERT_OBLASTS match the provider names of the table ids', () => {
    for (let slot = 0; slot < OBLAST_COUNT; slot++) {
      const id = ALERT_OBLAST_REGION_IDS[slot];
      if (id === null || id === undefined) continue;
      const provider = REGIONS.get(id)!.name;
      const ours = ALERT_OBLASTS[slot]!;
      const want = slot === 0 ? 'Автономна Республіка Крим' : slot === 9 ? ours : `${ours} область`;
      expect(provider, `slot ${slot}`).toBe(want);
    }
  });

  it('stateOf / ancestors / descendants', () => {
    expect(REGIONS.stateOf('351')).toBe('9'); // Nikopol community -> Dnipropetrovsk
    expect(REGIONS.ancestors('351')).toEqual(['47', '9']);
    expect(REGIONS.stateOf('47')).toBe('9');
    expect(REGIONS.stateOf('9')).toBe('9');
    expect(REGIONS.stateOf('nope')).toBeUndefined();
    expect(REGIONS.ancestors('9')).toEqual([]);
    const d = REGIONS.descendants('47');
    expect(d).toContain('351');
    expect(d).not.toContain('47');
    expect(REGIONS.descendants('9').length).toBeGreaterThan(d.length);
    expect(REGIONS.descendants('351')).toEqual([]);
  });

  it('city-communities 564, 926, 1293 belong to their own oblast, not to a State of their own', () => {
    for (const [id, state] of [
      ['564', '12'],
      ['926', '17'],
      ['1293', '22'],
    ] as const) {
      expect(REGIONS.get(id)).toMatchObject({ type: 'Community', parent: state });
      expect(REGIONS.stateOf(id)).toBe(state);
      expect(REGIONS.descendants(state)).toContain(id);
      expect(slotOfOblastId(state)).toBeGreaterThan(0);
    }
    expect(regionBelongsToOblast('564', 7)).toBe(true);
    expect(regionBelongsToOblast('564', 21)).toBe(false);
  });

  it('Kyiv city and Crimea have no children; the test region is excluded', () => {
    expect(REGIONS.children('31')).toEqual([]);
    expect(REGIONS.children('9999')).toEqual([]);
    expect(EXCLUDED_REGION_IDS.has('0')).toBe(true);
    expect(EXCLUDED_REGION_IDS.has('9999')).toBe(true);
    expect(EXCLUDED_REGION_IDS.has('31')).toBe(false);
  });

  it('listForOblast: districts first then communities with their district; at most about 150 items', () => {
    const l = listForOblast(3);
    expect(l.length).toBeGreaterThan(10);
    expect(l.length).toBeLessThan(200);
    const firstCommunity = l.findIndex((x) => x.type === 'Community');
    expect(l.slice(0, firstCommunity).every((x) => x.type === 'District')).toBe(true);
    expect(l.slice(firstCommunity).every((x) => x.type === 'Community')).toBe(true);
    expect(l.find((x) => x.id === '351')).toMatchObject({ type: 'Community', districtId: '47' });
    expect(listForOblast(7).find((x) => x.id === '564')).toEqual({
      id: '564',
      name: expect.any(String),
      type: 'Community',
    });
    expect(listForOblast(9)).toEqual([]);
    expect(listForOblast(0)).toEqual([]);
    expect(listForOblast(18)).toEqual([]);
    expect(listForOblast(99)).toEqual([]);
    expect(oblastRegionId(99)).toBeNull();
  });

  it('regionBelongsToOblast: districts and communities only, of that oblast only', () => {
    expect(regionBelongsToOblast('351', 3)).toBe(true);
    expect(regionBelongsToOblast('47', 3)).toBe(true);
    expect(regionBelongsToOblast('351', 21)).toBe(false);
    expect(regionBelongsToOblast('9', 3)).toBe(false); // the oblast itself is not a selection
    expect(regionBelongsToOblast('nope', 3)).toBe(false);
    expect(regionBelongsToOblast('351', 18)).toBe(false);
  });
});

describe('buildRegionIndex', () => {
  it('rejects duplicate ids and unknown parents', () => {
    const a: RegionRecord = { id: '1', name: 'a', type: 'State', parent: null };
    expect(() => buildRegionIndex([a, a])).toThrow(/duplicate/);
    expect(() => buildRegionIndex([{ ...a, id: '2', parent: '9' }])).toThrow(/unknown parent/);
  });
});

describe('refresh-ua-regions tool', () => {
  const sample = {
    states: [
      {
        regionId: '8',
        regionName: 'Волинська область',
        regionType: 'State',
        regionChildIds: [
          {
            regionId: '81',
            regionName: 'Район',
            regionType: 'District',
            regionChildIds: [{ regionId: '811', regionName: 'Громада', regionType: 'Community' }],
          },
        ],
      },
      { regionId: '564', regionName: 'м. Запоріжжя', regionType: 'State' },
    ],
  };
  it('flattens, sorts and gives the city-community its oblast as parent', () => {
    const l = flattenRegions(sample);
    expect(l.map((r: RegionRecord) => r.id)).toEqual(['8', '81', '564', '811']);
    expect(l.find((r: RegionRecord) => r.id === '564')).toMatchObject({
      type: 'Community',
      parent: '12',
    });
    expect(l.find((r: RegionRecord) => r.id === '811')?.parent).toBe('81');
  });
  it('rejects a bad shape and duplicates', () => {
    expect(() => flattenRegions({})).toThrow();
    expect(() => flattenRegions({ states: [{ regionId: 'x' }] })).toThrow();
    const dup = { states: [sample.states[0], sample.states[0]] };
    expect(() => flattenRegions(dup)).toThrow(/duplicate/);
  });
  it('refuses a short list or a lost slot id, accepts the shipped one', () => {
    expect(validateRegions(flattenRegions(sample), ['8']).join()).toMatch(/only 4 regions/);
    expect(validateRegions([...REGIONS.all()], ALERT_OBLAST_REGION_IDS)).toEqual([]);
    const lost = REGIONS.all().filter((r) => r.id !== '22');
    expect(validateRegions(lost, ALERT_OBLAST_REGION_IDS).join()).toMatch(/22 is missing/);
  });
  it('diffs added / removed / renamed', () => {
    const a = flattenRegions(sample);
    const b = a
      .filter((r: RegionRecord) => r.id !== '811')
      .map((r: RegionRecord) => (r.id === '81' ? { ...r, name: 'Інший' } : r))
      .concat([{ id: '9', name: 'x', type: 'State', parent: null }]);
    const d = diffRegions(a, b);
    expect(d.added.map((r: RegionRecord) => r.id)).toEqual(['9']);
    expect(d.removed.map((r: RegionRecord) => r.id)).toEqual(['811']);
    expect(d.renamed.map((r: RegionRecord) => r.id)).toEqual(['81']);
  });
  it('serialize writes one region per line and round-trips', () => {
    const l = flattenRegions(sample);
    const text = serialize(l);
    expect(text.split('\n').length).toBe(l.length + 3);
    expect(JSON.parse(text)).toEqual(l);
    // the committed file is exactly what the tool writes
    const committed = readFileSync(new URL('./ua-regions.json', import.meta.url), 'utf8');
    expect(serialize([...REGIONS.all()])).toBe(committed);
  });
});

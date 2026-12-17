import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ALERT_OBLAST_REGION_IDS } from '@medtablo/shared';
import { flattenRegions } from '../../scripts/refresh-ua-regions.mjs';
import { derive, buildOblastString } from './derive.js';
import { normalizeAlerts, type AlertSnapshot, type RawAlert } from './normalize.js';
import { buildRegionIndex, type RegionRecord } from './regions/regions.js';

const fx = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
const index = buildRegionIndex(flattenRegions(fx('regions.sample.json')) as RegionRecord[]);
const sample = (): AlertSnapshot => normalizeAlerts(fx('alerts.sample.json'));
const air = (regionId: string, ...levels: string[]): RawAlert => ({
  regionId,
  type: 'AIR',
  levels,
});
const snap = (...alerts: RawAlert[]): AlertSnapshot => ({ alerts, entries: alerts.length });
const slotOf = (stateId: string): number => ALERT_OBLAST_REGION_IDS.indexOf(stateId);

describe('derive on the real-shape fixtures', () => {
  const d = derive(sample(), index);

  it('an oblast-level (State) alert is red for the oblast and everything below it', () => {
    expect(d.statusOf('16')).toBe('R'); // Luhansk
    for (const child of index.descendants('16')) expect(d.statusOf(child)).toBe('R');
  });

  it('Crimea stays N and the map slot is U: the stale 2022 red is not an alert', () => {
    expect(d.statusOf('9999')).toBe('N');
    expect(d.mapString()[0]).toBe('U');
    expect(d.mapString()[18]).toBe('U');
  });

  it('an inherited district alert inside a Community entry collapses into the one district alert', () => {
    // Nikopol 351 lists AIR 351 and AIR 47; 349 lists only the inherited AIR 47 (+ ARTILLERY)
    expect(d.statusOf('47')).toBe('R');
    expect(d.statusOf('351')).toBe('R');
    expect(d.statusOf('349')).toBe('R'); // only the inherited district alert plus an ignored ARTILLERY
    // 1313 Vovchansk: own ARTILLERY/URBAN_FIGHTS ignored, inherited AIR 122 counts
    expect(d.statusOf('1313')).toBe('R');
    const distinct = new Set(
      sample()
        .alerts.filter((a) => a.type === 'AIR' && a.regionId !== '9999' && a.regionId !== '99999')
        .map((a) => a.regionId),
    );
    expect(d.airAlerts).toBe(distinct.size); // 47 listed in many entries counts once
  });

  it('ARTILLERY and URBAN_FIGHTS never count and are tallied for the admin', () => {
    expect(d.ignoredTypes.ARTILLERY).toBeGreaterThan(0);
    expect(d.ignoredTypes.URBAN_FIGHTS).toBe(1);
    expect(d.ignoredTypes.AIR).toBeUndefined();
  });

  it('a community own AIR Yellow under a district with Red is Red (highest wins); a lone Yellow stays Y', () => {
    expect(d.statusOf('353')).toBe('R'); // own Yellow + inherited district Red
    expect(d.statusOf('1600')).toBe('Y'); // Yellow community, nothing above it
  });

  it('two Chernihiv districts Yellow: the oblast is P, the districts Y, the others N', () => {
    expect(d.statusOf('25')).toBe('P');
    expect(d.statusOf('141')).toBe('Y');
    expect(d.statusOf('144')).toBe('Y');
    expect(d.statusOf('140')).toBe('N');
    expect(d.statusOf('1600')).toBe('Y');
    expect(d.statusOf('143')).toBe('P'); // its community 1600 has a Yellow alert
  });

  it('Zaporizhzhia: all 5 districts Red and no State entry -> promoted oblast red, oblast level only', () => {
    expect(d.promoted).toContain('12');
    expect(d.statusOf('12')).toBe('R');
    expect(d.mapString()[slotOf('12')]).toBe('R');
    // the city-community 564 is exact: its own alerts only, the promotion does not cascade
    const only = derive(
      snap(
        ...index
          .children('12')
          .filter((c) => index.get(c)?.type === 'District')
          .map((c) => air(c, 'Red')),
      ),
      index,
    );
    expect(only.statusOf('12')).toBe('R');
    expect(only.statusOf('564')).toBe('N');
  });

  it('Kharkiv: the city-community 1293 and two districts make the oblast partial, not red', () => {
    expect(d.statusOf('1293')).toBe('R');
    expect(d.statusOf('22')).toBe('P');
    expect(d.mapString()[slotOf('22')]).toBe('P');
  });

  it('Dnipropetrovsk with one district alerted is partial', () => {
    expect(d.statusOf('9')).toBe('P');
  });

  it('an unknown region id is counted, never shown', () => {
    expect(d.unknownRegions).toEqual(['99999']);
  });

  it('the map has 27 characters for ALL slots from the single response', () => {
    const m = d.mapString();
    expect(m).toMatch(/^[RYPNU]{27}$/);
    expect(m[slotOf('16')]).toBe('R');
    expect(m[slotOf('25')]).toBe('P');
    expect(m[slotOf('31')]).toBe('N');
    expect(m[slotOf('14')]).toBe('N'); // Kyiv oblast: no alert in the fixture
  });
});

describe('derive: rules one by one', () => {
  it('empty snapshot: everything N, map has U only for the two no-data slots', () => {
    const d = derive(snap(), index);
    expect(d.mapString()).toBe(`U${'N'.repeat(17)}U${'N'.repeat(8)}`);
    expect(d.airAlerts).toBe(0);
  });

  it('the highest level of an alert wins; unknown level words are ignored', () => {
    expect(derive(snap(air('141', 'Yellow', 'Red')), index).statusOf('141')).toBe('R');
    expect(derive(snap(air('141', 'Purple', 'Yellow')), index).statusOf('141')).toBe('Y');
    expect(derive(snap(air('141', 'Purple')), index).statusOf('141')).toBe('N'); // no usable level
    expect(derive(snap(air('141')), index).statusOf('141')).toBe('N');
    expect(derive(snap(air('141', 'RED')), index).statusOf('141')).toBe('R');
  });

  it('the same alert repeated is one alert; the highest copy wins', () => {
    const d = derive(snap(air('141', 'Yellow'), air('141', 'Red'), air('141', 'Yellow')), index);
    expect(d.statusOf('141')).toBe('R');
    expect(d.airAlerts).toBe(1);
  });

  it('the test region and Crimea are excluded', () => {
    const d = derive(snap(air('0', 'Red'), air('9999', 'Red')), index);
    expect(d.airAlerts).toBe(0);
    expect(d.unknownRegions).toEqual([]);
    expect(d.mapString()).toBe(`U${'N'.repeat(17)}U${'N'.repeat(8)}`);
  });

  it('an oblast alert covers a district even when the district has none, in both levels', () => {
    expect(derive(snap(air('25', 'Yellow')), index).statusOf('141')).toBe('Y');
    expect(derive(snap(air('25', 'Yellow'), air('141', 'Red')), index).statusOf('141')).toBe('R');
    expect(derive(snap(air('25', 'Red'), air('141', 'Yellow')), index).statusOf('141')).toBe('R');
  });

  it('a district alert does not make a SIBLING district alerted', () => {
    const d = derive(snap(air('141', 'Red')), index);
    expect(d.statusOf('140')).toBe('N');
    expect(d.statusOf('25')).toBe('P');
  });

  it('promotion takes the LOWEST district level; a missing district blocks it', () => {
    const districts = index.children('25');
    expect(districts.length).toBeGreaterThanOrEqual(3);
    const all = districts.map((x, i) => air(x, i === 0 ? 'Red' : 'Yellow'));
    const d = derive(snap(...all), index);
    expect(d.statusOf('25')).toBe('Y'); // one Red + the rest Yellow: the oblast as a whole is Yellow
    expect(d.statusOf(districts[0]!)).toBe('R');
    expect(d.statusOf(districts[1]!)).toBe('Y'); // a selected district is exact
    expect(d.promoted).toEqual(['25']);
    const notAll = derive(snap(...all.slice(1)), index);
    expect(notAll.statusOf('25')).toBe('P');
    expect(notAll.promoted).toEqual([]);
    const reds = derive(snap(...districts.map((x) => air(x, 'Red'))), index);
    expect(reds.statusOf('25')).toBe('R');
  });

  it('promotion can be switched off (UKRAINEALARM_PROMOTE_OBLAST=false): the oblast stays P', () => {
    const all = index.children('25').map((x) => air(x, 'Red'));
    const d = derive(snap(...all), index, { promoteOblast: false });
    expect(d.statusOf('25')).toBe('P');
    expect(d.promoted).toEqual([]);
  });

  it('community-level alerts (city-communities too) never make an OBLAST partial or change the map', () => {
    const community = index.children('143')[0]!;
    for (const id of [community, '564', '1293']) {
      const d = derive(snap(air(id, 'Red')), index);
      expect(d.statusOf(id), id).toBe('R'); // a clinic that selected it sees it
      expect(d.mapString(), id).toBe(`U${'N'.repeat(17)}U${'N'.repeat(8)}`);
    }
  });

  it('a district with an alerted community is partial (a clinic that selected the district sees P)', () => {
    const d = derive(snap(air(index.children('143')[0]!, 'Red')), index);
    expect(d.statusOf('143')).toBe('P');
    expect(d.statusOf('140')).toBe('N'); // a sibling district
    expect(d.statusOf('25')).toBe('N'); // the oblast
    expect(d.mapString()).toBe(`U${'N'.repeat(17)}U${'N'.repeat(8)}`);
  });

  it('an own State alert is not overwritten by promotion', () => {
    const districts = index.children('25');
    const d = derive(snap(air('25', 'Yellow'), ...districts.map((x) => air(x, 'Red'))), index);
    // the oblast keeps its OWN level; the districts are red
    expect(d.statusOf('25')).toBe('Y');
    expect(d.statusOf(districts[0]!)).toBe('R');
    expect(d.promoted).toEqual([]);
  });

  it('unknown ids are collected once, sorted', () => {
    const d = derive(snap(air('777', 'Red'), air('777', 'Red'), air('555', 'Yellow')), index);
    expect(d.unknownRegions).toEqual(['555', '777']);
  });

  it('ids of regions with no alert are N and an id the index does not know is N', () => {
    const d = derive(snap(), index);
    expect(d.statusOf('141')).toBe('N');
    expect(d.statusOf('nope')).toBe('N');
  });

  it('buildOblastString: U exactly for slots 0 and 18 whatever the status function says', () => {
    const s = buildOblastString(() => 'R');
    expect(s).toBe(`U${'R'.repeat(17)}U${'R'.repeat(8)}`);
    expect(s).toHaveLength(27);
  });
});

describe('derive on the full real sample (2026-12-06)', () => {
  const full = derive(normalizeAlerts(fx('alerts.full.json')));

  it('map and promoted oblasts', () => {
    // Checked against the raw sample by hand: slots 3, 4, 7, 21 every district Red (promoted),
    // 12 a State alert, 10 and 26 some districts Yellow (partial), 0 and 18 no data.
    expect(full.mapString()).toBe('UNNRRNNRNNPNRNNNNNUNNRNNNNP');
    expect([...full.promoted].sort()).toEqual(['12', '22', '28', '9']);
    expect(full.unknownRegions).toEqual([]);
  });
});

describe('derive: startOf, the provider start time of a region (R2.2)', () => {
  const at = (iso: string) => Date.parse(iso);
  const T1 = at('2026-12-06T10:00:00Z');
  const T2 = at('2026-12-06T10:30:00Z');
  const timed = (regionId: string, startedAt: number | undefined, level = 'Red'): RawAlert => ({
    regionId,
    type: 'AIR',
    levels: [level],
    ...(startedAt === undefined ? {} : { startedAt }),
  });

  it('own alert: its time; N region: null', () => {
    const d = derive(snap(timed('141', T1)), index);
    expect(d.startOf('141')).toBe(T1);
    expect(d.startOf('140')).toBeNull();
    expect(d.startOf('nope')).toBeNull();
  });

  it('an oblast-level alert gives its time to every region below it', () => {
    const d = derive(snap(timed('25', T1)), index);
    expect(d.startOf('25')).toBe(T1);
    expect(d.startOf('141')).toBe(T1);
  });

  it('the earliest contributing alert wins (district earlier than the oblast, and the reverse)', () => {
    expect(derive(snap(timed('25', T2), timed('141', T1)), index).startOf('141')).toBe(T1);
    expect(derive(snap(timed('25', T1), timed('141', T2)), index).startOf('141')).toBe(T1);
  });

  it('the same alert repeated (the provider copies a district into its communities) keeps the earliest time', () => {
    const d = derive(snap(timed('141', T2), timed('141', T1), timed('141', T2)), index);
    expect(d.startOf('141')).toBe(T1);
  });

  it('a partial oblast (P) takes the time of its alerted district', () => {
    const d = derive(snap(timed('141', T1)), index);
    expect(d.statusOf('25')).toBe('P');
    expect(d.startOf('25')).toBe(T1);
  });

  it('a promoted oblast (every district alerted) takes the earliest district time', () => {
    const districts = index.children('25');
    const all = districts.map((x, i) => timed(x, i === 0 ? T2 : T1));
    const d = derive(snap(...all), index);
    expect(d.statusOf('25')).toBe('R');
    expect(d.startOf('25')).toBe(T1);
  });

  it('an alert without a time gives null; another alert with a time does not hide it', () => {
    expect(derive(snap(timed('141', undefined)), index).startOf('141')).toBeNull();
    expect(derive(snap(timed('141', undefined), timed('25', T1)), index).startOf('141')).toBe(T1);
  });

  it('a non-AIR alert and the excluded regions never give a start time', () => {
    const art: RawAlert = { regionId: '141', type: 'ARTILLERY', levels: ['Red'], startedAt: T1 };
    expect(derive(snap(art), index).startOf('141')).toBeNull();
    expect(derive(snap(timed('9999', T1)), index).startOf('9999')).toBeNull();
  });
});

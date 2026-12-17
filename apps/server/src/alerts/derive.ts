// Layer A of ADR 0015 decision 3: from a normalized snapshot and the region hierarchy to the status
// of every region (R/Y/P/N) and the 27-character map string. Pure: no I/O, no clock, no state.
import {
  ALERT_NO_DATA_SLOTS,
  ALERT_OBLAST_REGION_IDS,
  OBLAST_COUNT,
  type AlertStatusChar,
} from '@medtablo/shared';
import type { AlertSnapshot } from './normalize.js';
import { EXCLUDED_REGION_IDS, REGIONS, type RegionIndex } from './regions/regions.js';

export type AlertRank = 'R' | 'Y';

const RANK_VALUE: Record<AlertRank, number> = { Y: 1, R: 2 };

function higher(a: AlertRank | undefined, b: AlertRank | undefined): AlertRank | undefined {
  if (!a) return b;
  if (!b) return a;
  return RANK_VALUE[a] >= RANK_VALUE[b] ? a : b;
}

/** The weaker of two levels. */
function lower(a: AlertRank | undefined, b: AlertRank): AlertRank {
  return !a || RANK_VALUE[b] < RANK_VALUE[a] ? b : a;
}

/** `Red` -> R, `Yellow` -> Y (case-insensitive); anything else is not a usable level. */
function rankOf(word: string): AlertRank | undefined {
  const w = word.toLowerCase();
  return w === 'red' ? 'R' : w === 'yellow' ? 'Y' : undefined;
}

export interface Derived {
  /**
   * Status of any region id: R/Y (own or inherited from an ancestor; for a promoted oblast, the
   * oblast itself only), P (an oblast with an alerted DISTRICT, or a district with an alerted
   * community), else N.
   */
  statusOf(regionId: string): AlertStatusChar;
  /**
   * When the alert behind `statusOf(regionId)` began, by the provider's own time (epoch ms): the
   * earliest start among the alerts that make the status (own, an ancestor's, the districts of a
   * promoted or partial oblast, the communities of a partial district). Null when the status is N
   * or the provider gave no usable time (R2.2).
   */
  startOf(regionId: string): number | null;
  /** The 27-character map string (R Y P N U) in slot order. */
  mapString(): string;
  /** Distinct AIR alerts kept (after dedup, exclusion and unknown-id removal). */
  airAlerts: number;
  /** Distinct region ids met in the answer that the hierarchy does not know (log once per id). */
  unknownRegions: string[];
  /** Distinct non-AIR alerts by type (ARTILLERY, ...): counted for the admin, never shown. */
  ignoredTypes: Record<string, number>;
  /** Oblast ids promoted to an oblast-level alert because every district has one. */
  promoted: string[];
}

export interface DeriveOptions {
  /** Whole-oblast promotion (UKRAINEALARM_PROMOTE_OBLAST, default on). */
  promoteOblast?: boolean;
}

/**
 * Rules: only `AIR`; level = highest of the alert's levels; keyed by `activeAlerts[].regionId`
 * and deduplicated (inherited copies inside Community entries collapse); the test region and
 * Crimea are excluded; unknown ids are counted and ignored.
 * An oblast is partial (P) only through its DISTRICTS: community alerts, city-communities
 * included, never reach the oblast or the map. A district with an alerted community is P, so a
 * clinic that selected the district sees it (customer decision 2026-12-07).
 * Promotion: an oblast with no own alert whose EVERY district has one counts as alerted itself, at
 * the LOWEST district level; it is not inherited by anything below.
 */
export function derive(
  snapshot: AlertSnapshot,
  index: RegionIndex = REGIONS,
  options: DeriveOptions = {},
): Derived {
  const own = new Map<string, AlertRank>();
  const unknown = new Set<string>();
  const ignoredSeen = new Set<string>();
  const ignoredTypes = Object.create(null) as Record<string, number>;
  /** Earliest provider start of each alerted region (copies of one alert collapse to the earliest). */
  const ownStart = new Map<string, number>();

  for (const a of snapshot.alerts) {
    if (a.type !== 'AIR') {
      const key = `${a.type}|${a.regionId}`;
      if (!ignoredSeen.has(key)) {
        ignoredSeen.add(key);
        ignoredTypes[a.type] = (ignoredTypes[a.type] ?? 0) + 1;
      }
      continue;
    }
    if (EXCLUDED_REGION_IDS.has(a.regionId)) continue;
    if (!index.has(a.regionId)) {
      unknown.add(a.regionId);
      continue;
    }
    let rank: AlertRank | undefined;
    for (const l of a.levels) rank = higher(rank, rankOf(l));
    if (!rank) continue; // no usable level: dropped
    own.set(a.regionId, higher(own.get(a.regionId), rank) as AlertRank);
    if (a.startedAt !== undefined) {
      const known = ownStart.get(a.regionId);
      ownStart.set(a.regionId, known === undefined ? a.startedAt : Math.min(known, a.startedAt));
    }
  }

  const districtsOf = (stateId: string): string[] =>
    index.children(stateId).filter((c) => index.get(c)?.type === 'District');

  // Whole-oblast promotion (the Donetsk/Zaporizhzhia case: no State entry, all districts alerted).
  const promotion = new Map<string, AlertRank>();
  for (const r of index.all()) {
    if (options.promoteOblast === false) break;
    if (r.type !== 'State' || own.has(r.id) || EXCLUDED_REGION_IDS.has(r.id)) continue;
    const districts = districtsOf(r.id);
    if (districts.length === 0 || !districts.every((d) => own.has(d))) continue;
    let level: AlertRank | undefined;
    for (const d of districts) level = lower(level, own.get(d)!);
    promotion.set(r.id, level!);
  }
  const promoted = [...promotion.keys()];

  /** An oblast is partial through its districts only; a district through its communities. */
  const partial = (id: string): boolean => {
    const type = index.get(id)?.type;
    if (type === 'State') return districtsOf(id).some((d) => own.has(d));
    return type === 'District' && index.descendants(id).some((d) => own.has(d));
  };

  const memo = new Map<string, AlertStatusChar>();
  const statusOf = (id: string): AlertStatusChar => {
    const hit = memo.get(id);
    if (hit) return hit;
    let s: AlertStatusChar = 'N';
    if (index.has(id) && !EXCLUDED_REGION_IDS.has(id)) {
      let lv = higher(own.get(id), promotion.get(id));
      for (const anc of index.ancestors(id)) lv = higher(lv, own.get(anc));
      if (lv) s = lv;
      else if (partial(id)) s = 'P';
    }
    memo.set(id, s);
    return s;
  };

  const startMemo = new Map<string, number | null>();
  const startOf = (id: string): number | null => {
    const hit = startMemo.get(id);
    if (hit !== undefined) return hit;
    const status = statusOf(id);
    let earliest: number | null = null;
    if (status !== 'N') {
      const take = (regionId: string) => {
        const t = ownStart.get(regionId);
        if (t !== undefined && (earliest === null || t < earliest)) earliest = t;
      };
      take(id);
      for (const anc of index.ancestors(id)) take(anc);
      const type = index.get(id)?.type;
      if (promotion.has(id) || (status === 'P' && type === 'State')) {
        for (const d of districtsOf(id)) take(d);
      } else if (status === 'P') {
        for (const d of index.descendants(id)) take(d);
      }
    }
    startMemo.set(id, earliest);
    return earliest;
  };

  return {
    statusOf,
    startOf,
    mapString: () => buildOblastString(statusOf),
    airAlerts: own.size,
    unknownRegions: [...unknown].sort(),
    ignoredTypes,
    promoted,
  };
}

/** 27 characters in slot order; `U` for slots the provider cannot tell us about (Crimea, Sevastopol). */
export function buildOblastString(statusOf: (regionId: string) => AlertStatusChar): string {
  let out = '';
  for (let slot = 0; slot < OBLAST_COUNT; slot++) {
    const id = ALERT_OBLAST_REGION_IDS[slot] ?? null;
    out += id === null || ALERT_NO_DATA_SLOTS.includes(slot) ? 'U' : statusOf(id);
  }
  return out;
}

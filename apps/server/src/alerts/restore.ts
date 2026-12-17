// Pure helpers shared by the service and its restore after a restart (R2.2, ADR 0039): what a
// clinic's settings mean as a key, which provider regions a clinic watches, and which alert a stored
// state means for a clinic. No I/O, no clock: tested in restore.test.ts.
import {
  ALERT_OBLAST_REGION_IDS,
  computeLevel,
  type AlertLevel,
  type AlertSettings,
  type AlertStatusChar,
} from '@medtablo/shared';
import { regionBelongsToOblast } from './regions/regions.js';
import type { RestoredRegion } from './state-keeper.js';

/** What the settings of an organization mean for the state: one key, so a change drops a held level. */
export const keyOf = (cfg: AlertSettings): string =>
  `${cfg.oblast}|${cfg.regionId ?? ''}|${cfg.partialAsYellow}`;

/** The start the boards show: the provider's time, never later than now; none known = now. */
export const sinceOf = (start: number | null, t: number): number =>
  start === null ? t : Math.min(start, t);

/** The selected district/community of a clinic when it belongs to its oblast, else null. */
export const selectedRegion = (cfg: AlertSettings): string | null =>
  cfg.oblast !== null && cfg.regionId && regionBelongsToOblast(cfg.regionId, cfg.oblast)
    ? cfg.regionId
    : null;

/** The provider region ids the clinics watch: each one's oblast and its selected district/community. */
export function watchedRegionIds(configs: Iterable<AlertSettings>): string[] {
  const ids = new Set<string>();
  for (const cfg of configs) {
    if (cfg.oblast === null) continue;
    const oblastId = ALERT_OBLAST_REGION_IDS[cfg.oblast] ?? null;
    if (oblastId !== null) ids.add(oblastId);
    const region = selectedRegion(cfg);
    if (region) ids.add(region);
  }
  return [...ids];
}

/** The alert a restored state means for one organization, by the same rules as a live answer. */
export interface Baseline {
  level: AlertLevel;
  startedAt: number;
  regionId: string | null;
}
export function baselineOf(
  cfg: AlertSettings,
  states: ReadonlyMap<string, RestoredRegion>,
): Baseline | null {
  if (cfg.oblast === null) return null;
  const oblastId = ALERT_OBLAST_REGION_IDS[cfg.oblast] ?? null;
  if (oblastId === null) return null;
  const oblastRow = states.get(oblastId);
  const oblast: AlertStatusChar = oblastRow?.status ?? 'N';
  const regionId = selectedRegion(cfg);
  const regionRow = regionId ? states.get(regionId) : undefined;
  // A district below an alerted oblast shares its alert even when it was not stored on its own.
  const region: AlertStatusChar | null = regionId
    ? (regionRow?.status ?? (oblast === 'R' || oblast === 'Y' ? oblast : 'N'))
    : null;
  const level = computeLevel({ oblast, regionId, region, partialAsYellow: cfg.partialAsYellow });
  if (level === 'none') return null;
  const row = regionRow ?? oblastRow;
  return row ? { level, startedAt: row.startedAt, regionId } : null;
}

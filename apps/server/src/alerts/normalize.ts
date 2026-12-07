// Ukraine Alarm GET /api/v3/alerts -> AlertSnapshot (ADR 0015 decision 1/3). Pure.
// One malformed entry or alert is skipped and counted (it must not hide all the others); a body
// that is not an array, or has content of which nothing can be read, is an ERROR (the caller keeps
// the previous snapshot): a changed format must never be read as "no alerts".
import { ALERT_REGION_ID_PATTERN } from '@medtablo/shared';

/** More entries than this refuses the body (the real answer has ~45). */
export const MAX_ENTRIES = 5000;
/** Alerts per entry that are read (the real answer has <= 4); the rest are counted as skipped. */
export const MAX_ALERTS_PER_ENTRY = 32;
const TYPE_PATTERN = /^[A-Za-z][A-Za-z_]{0,31}$/;
const MAX_LEVELS = 8;
const MAX_LEVEL_LENGTH = 16;

/** One active alert with the level words the provider gave it (`Red`, `Yellow`, ...). */
export interface RawAlert {
  /** The region the alert is ABOUT (`activeAlerts[].regionId`), never the entry's own id. */
  regionId: string;
  /** `AIR`, `ARTILLERY`, `URBAN_FIGHTS`, anything else the provider invents. */
  type: string;
  levels: string[];
}

export interface AlertSnapshot {
  /** Every activeAlerts item of every entry, flat (inherited copies included; derive dedups). */
  alerts: RawAlert[];
  /** Number of entries in the answer (for the log / status). */
  entries: number;
  /** Malformed entries / alerts that were left out. */
  skipped?: number;
}

export class BadSnapshotError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'BadSnapshotError';
  }
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Throws `BadSnapshotError` (the message is a fixed reason, never part of the body). */
export function normalizeAlerts(json: unknown): AlertSnapshot {
  if (!Array.isArray(json)) throw new BadSnapshotError('not an array');
  if (json.length > MAX_ENTRIES) throw new BadSnapshotError('too many entries');
  const alerts: RawAlert[] = [];
  let skipped = 0;
  for (const entry of json as unknown[]) {
    if (!isObj(entry) || !Array.isArray(entry.activeAlerts)) {
      skipped++;
      continue;
    }
    const list = entry.activeAlerts as unknown[];
    skipped += Math.max(0, list.length - MAX_ALERTS_PER_ENTRY);
    for (const a of list.slice(0, MAX_ALERTS_PER_ENTRY)) {
      if (
        !isObj(a) ||
        typeof a.regionId !== 'string' ||
        !ALERT_REGION_ID_PATTERN.test(a.regionId) ||
        typeof a.type !== 'string' ||
        !TYPE_PATTERN.test(a.type) ||
        !Array.isArray(a.activeAlertLevels)
      ) {
        skipped++;
        continue;
      }
      const levels: string[] = [];
      for (const l of (a.activeAlertLevels as unknown[]).slice(0, MAX_LEVELS)) {
        if (isObj(l) && typeof l.alertLevel === 'string' && l.alertLevel.length <= MAX_LEVEL_LENGTH)
          levels.push(l.alertLevel);
      }
      alerts.push({ regionId: a.regionId, type: a.type, levels });
    }
  }
  if (skipped > 0 && alerts.length === 0) throw new BadSnapshotError('nothing readable');
  return { alerts, entries: json.length, skipped };
}

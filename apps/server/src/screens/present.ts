import type { ClientKind, Screen } from '@medtablo/shared';
import type { Liveness } from './liveness.js';
import { statusAt } from './liveness.js';

export const SCREEN_SELECT = {
  id: true,
  name: true,
  floorId: true,
  tokenHash: true,
  lastSeenAt: true,
  clientKind: true,
  appVersion: true,
  groupId: true,
  template: true,
  eduGroupId: true,
  eduAllBranches: true,
  sportVenueId: true,
  cultureVenueId: true,
  transportStopId: true,
  createdAt: true,
} as const;

interface Row {
  id: string;
  name: string;
  floorId: string | null;
  /** Read only to tell paired from unpaired; never copied to the DTO. */
  tokenHash: string | null;
  lastSeenAt: Date | null;
  clientKind: string | null;
  appVersion: string | null;
  groupId: string | null;
  template?: string;
  eduGroupId?: string | null;
  eduAllBranches?: boolean;
  sportVenueId?: string | null;
  cultureVenueId?: string | null;
  transportStopId?: string | null;
  createdAt: Date;
}

/**
 * Admin DTO, built field by field (never a spread of the row). Liveness in memory wins; after a
 * restart the throttled database copy is used and mode/version are unknown until the next beat.
 */
export function presentScreen(row: Row, liveness: Liveness, now: number): Screen {
  const paired = row.tokenHash !== null;
  const live = paired ? liveness.get(row.id) : undefined;
  const seen = live?.seenAt ?? row.lastSeenAt?.getTime() ?? null;
  // An unpaired screen has no device: offline whatever its last beat was.
  const status = paired ? statusAt(seen, now) : 'offline';
  return {
    id: row.id,
    name: row.name,
    floorId: row.floorId,
    paired,
    status,
    lastSeenAt: seen === null ? null : new Date(seen).toISOString(),
    mode: status === 'online' ? (live?.beat?.mode ?? null) : null,
    playerVersion: live?.beat?.v ?? null,
    // The database copy covers the time after a restart; an unpaired screen has no device.
    client: paired ? (live?.beat?.client ?? (row.clientKind as ClientKind | null)) : null,
    appVersion: paired ? row.appVersion : null,
    groupId: row.groupId,
    ...(row.template === 'education'
      ? {
          template: 'education' as const,
          eduGroupId: row.eduGroupId ?? null,
          eduAllBranches: row.eduAllBranches ?? false,
        }
      : row.template === 'sport'
        ? { template: 'sport' as const, sportVenueId: row.sportVenueId ?? null }
        : row.template === 'culture'
          ? { template: 'culture' as const, cultureVenueId: row.cultureVenueId ?? null }
          : row.template === 'transport'
            ? { template: 'transport' as const, transportStopId: row.transportStopId ?? null }
            : {}),
    createdAt: row.createdAt.toISOString(),
  };
}

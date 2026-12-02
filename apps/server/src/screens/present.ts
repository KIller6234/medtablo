import type { Screen } from '@medtablo/shared';
import type { Liveness } from './liveness.js';
import { statusAt } from './liveness.js';

export const SCREEN_SELECT = {
  id: true,
  name: true,
  floorId: true,
  lastSeenAt: true,
  createdAt: true,
} as const;

interface Row {
  id: string;
  name: string;
  floorId: string | null;
  lastSeenAt: Date | null;
  createdAt: Date;
}

/**
 * Admin DTO, built field by field (never a spread of the row). Liveness in memory wins; after a
 * restart the throttled database copy is used and mode/version are unknown until the next beat.
 */
export function presentScreen(row: Row, liveness: Liveness, now: number): Screen {
  const live = liveness.get(row.id);
  const seen = live?.seenAt ?? row.lastSeenAt?.getTime() ?? null;
  const status = statusAt(seen, now);
  return {
    id: row.id,
    name: row.name,
    floorId: row.floorId,
    status,
    lastSeenAt: seen === null ? null : new Date(seen).toISOString(),
    mode: status === 'online' ? (live?.beat?.mode ?? null) : null,
    playerVersion: live?.beat?.v ?? null,
    client: live?.beat?.client ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

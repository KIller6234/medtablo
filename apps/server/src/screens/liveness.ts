import {
  SCREEN_LIMITS,
  type ClientKind,
  type ScreenMode,
  type ScreenStatus,
} from '@medtablo/shared';

export interface Beat {
  v: string;
  mode: ScreenMode;
  client: ClientKind;
  appVersion?: string | undefined;
  stateAgeSec?: number | undefined;
}

/** What is kept of the device in the database (the APK version only for the Android app). */
export interface Device {
  clientKind: ClientKind;
  appVersion: string | null;
}
const deviceOfBeat = (b: Beat): Device => ({
  clientKind: b.client,
  appVersion: b.client === 'android' ? (b.appVersion ?? null) : null,
});
const deviceKey = (b: Beat | null) => (b ? JSON.stringify(deviceOfBeat(b)) : undefined);

interface Entry {
  organizationId: string;
  seenAt: number;
  beat: Beat | null;
  /** Last value written to the database (ms), undefined = never written by this process. */
  flushedAt: number | undefined;
  /** Device last written to the database: a change is written at once. */
  flushedDevice: string | undefined;
}

/** `lastSeenAt` is written at most this often per screen (20 screens = ~10 writes/min). */
export const FLUSH_INTERVAL_MS = 120_000;

/** Status from the server clock: online up to and including the window, never = no heartbeat. */
export function statusAt(lastSeenMs: number | null, now: number): ScreenStatus {
  if (lastSeenMs === null) return 'never';
  return now - lastSeenMs <= SCREEN_LIMITS.onlineWindowMs ? 'online' : 'offline';
}

export interface LivenessDeps {
  clock: () => number;
  /**
   * Persists `lastSeenAt`. Resolves `false` when no row was updated (the screen was deleted):
   * the entry is forgotten. Errors are the caller's to log; liveness never throws.
   */
  write: (
    screenId: string,
    organizationId: string,
    at: Date,
    device?: Device,
  ) => Promise<boolean | void>;
  onError: (err: unknown) => void;
}

/**
 * In-memory source of truth for "is the screen alive" (ADR 0005 section 3). The database column
 * is only a throttled copy, used after a restart.
 */
export function createLiveness(deps: LivenessDeps) {
  const entries = new Map<string, Entry>();

  async function flush(id: string, e: Entry): Promise<void> {
    e.flushedAt = e.seenAt; // optimistic: parallel touches do not write twice
    e.flushedDevice = deviceKey(e.beat);
    try {
      const at = new Date(e.seenAt);
      const stored = await (e.beat
        ? deps.write(id, e.organizationId, at, deviceOfBeat(e.beat))
        : deps.write(id, e.organizationId, at));
      if (stored === false) entries.delete(id); // deleted while the heartbeat was in flight
    } catch (err) {
      // `touch` replaces the entry, so the CURRENT one (not the captured `e`) must retry.
      const cur = entries.get(id);
      if (cur) cur.flushedAt = cur.flushedDevice = undefined;
      e.flushedAt = undefined;
      deps.onError(err);
    }
  }

  return {
    /** A sign of life; `beat` is omitted for touches that carry no player state. */
    async touch(screenId: string, organizationId: string, beat: Beat | null): Promise<void> {
      const now = deps.clock();
      const prev = entries.get(screenId);
      const wasOffline = prev !== undefined && now - prev.seenAt > SCREEN_LIMITS.onlineWindowMs;
      const e: Entry = {
        organizationId,
        seenAt: now,
        beat: beat ?? prev?.beat ?? null,
        flushedAt: prev?.flushedAt,
        flushedDevice: prev?.flushedDevice,
      };
      entries.set(screenId, e);
      const deviceChanged = e.beat !== null && deviceKey(e.beat) !== e.flushedDevice;
      if (
        e.flushedAt === undefined ||
        wasOffline ||
        deviceChanged ||
        now - e.flushedAt >= FLUSH_INTERVAL_MS
      ) {
        await flush(screenId, e);
      }
    },
    get(screenId: string): { seenAt: number; beat: Beat | null } | undefined {
      return entries.get(screenId);
    },
    drop(screenId: string): void {
      entries.delete(screenId);
    },
    /** Writes every value that is newer than what the database has (shutdown). */
    async flushAll(): Promise<void> {
      const pending = [...entries].filter(([, e]) => e.flushedAt !== e.seenAt);
      await Promise.all(pending.map(([id, e]) => flush(id, e)));
    },
  };
}
export type Liveness = ReturnType<typeof createLiveness>;

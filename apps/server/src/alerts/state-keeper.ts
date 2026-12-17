// What is kept in the database about the running air-raid alerts, and when (R2.2, ADR 0039).
//
// The poller knows a status per provider region (R, Y, P or N). The keeper mirrors the NON-N
// statuses of the regions that some clinic watches into `AlertState`, one row per region, shared by
// all clinics of it. Pure logic over an `AlertStateStore`: no Prisma, no provider, no clock of its
// own (so every rule is tested with a fake clock and an in-memory store).
//  - a start, a level change and an end are written at once; the SAME state seen again is a
//    confirmation (`lastConfirmedAt`) written at most every `confirmEveryMs`, not every poll;
//  - a row ends only after two quiet polls in a row (like the alerts themselves), a row restored
//    after a restart after ONE (the first poll after a restart decides: it ended while we were down);
//  - the database is never required: a failing store is logged (rarely, without the error text)
//    and retried with the next poll; the poller runs from memory meanwhile.
import type { AlertStatusChar } from '@medtablo/shared';

/** A row older than this since its last confirmation is not trusted after a restart (owner, R2.2). */
export const RESTORE_MAX_AGE_MS = 30 * 60_000;
/** The same unchanged state is written again at most this often (a poll comes every 30 s). */
export const CONFIRM_EVERY_MS = 120_000;
/** Successful polls without the alert that end it. */
export const QUIET_POLLS_TO_END = 2;
const LOG_EVERY_MS = 5 * 60_000;

export type StoredStatus = 'R' | 'Y' | 'P';
export type StartedSource = 'provider' | 'detected';

export interface StoredAlertState {
  regionId: string;
  status: StoredStatus;
  /** Epoch ms. */
  startedAt: number;
  startedSource: StartedSource;
  /** Epoch ms of the last poll that confirmed the state. */
  lastConfirmedAt: number;
}

export interface AlertStateStore {
  load(): Promise<StoredAlertState[]>;
  save(rows: StoredAlertState[]): Promise<void>;
  remove(regionIds: string[]): Promise<void>;
}

/** One watched region as the last successful poll saw it. */
export interface WatchedRegion {
  regionId: string;
  status: AlertStatusChar;
  /** The provider's own start time (epoch ms) or null. */
  startedAt: number | null;
}

export interface RestoredRegion {
  regionId: string;
  status: StoredStatus;
  startedAt: number;
}

export interface RestoreResult {
  /** Confirmed within the trust window: shown again until a poll confirms or refutes it. */
  fresh: RestoredRegion[];
  /** Too old to trust (the server was down longer): never shown, but the journal closes them. */
  stale: RestoredRegion[];
}

type Logger = { warn(o: unknown, m?: string): void };

export interface AlertStateKeeperOptions {
  store: AlertStateStore;
  now?: () => number;
  log?: Logger;
  confirmEveryMs?: number;
  maxAgeMs?: number;
}

interface Tracked {
  status: StoredStatus;
  startedAt: number;
  startedSource: StartedSource;
  lastConfirmedAt: number;
  /** Quiet polls in a row; at QUIET_POLLS_TO_END the row is dropped. */
  quiet: number;
}

const isStored = (s: unknown): s is StoredStatus => s === 'R' || s === 'Y' || s === 'P';

export function createAlertStateKeeper(o: AlertStateKeeperOptions) {
  const store = o.store;
  const now = o.now ?? Date.now;
  const confirmEveryMs = o.confirmEveryMs ?? CONFIRM_EVERY_MS;
  const maxAgeMs = o.maxAgeMs ?? RESTORE_MAX_AGE_MS;

  /** What should be in the database. */
  const desired = new Map<string, Tracked>();
  /** What we know the database holds (updated only after a successful write). */
  const persisted = new Map<string, StoredAlertState>();
  let loaded = false;
  let lastWarn = -Infinity;
  /** The last attempt to read or write failed (a flag for the health view, never the error). */
  let failing = false;

  function warn(op: string, err: unknown): void {
    failing = true;
    if (now() - lastWarn < LOG_EVERY_MS) return;
    lastWarn = now();
    // The error's own text is never logged (it may carry connection details).
    o.log?.warn(
      { op, err: err instanceof Error ? err.name : 'unknown' },
      'alerts: the alert state could not be saved or read; running from memory',
    );
  }

  async function loadRows(): Promise<StoredAlertState[]> {
    const rows = (await store.load()).filter((r) => isStored(r.status));
    persisted.clear();
    for (const r of rows) persisted.set(r.regionId, { ...r });
    loaded = true;
    return rows;
  }

  /** Reads the rows once at start and sorts them by trust. Never throws. */
  async function restore(): Promise<RestoreResult> {
    let rows: StoredAlertState[];
    try {
      rows = await loadRows();
      failing = false;
    } catch (err) {
      warn('load', err);
      return { fresh: [], stale: [] };
    }
    const t = now();
    const fresh: RestoredRegion[] = [];
    const stale: RestoredRegion[] = [];
    for (const r of rows) {
      // A start "in the future" (the clock was set back) is no later than now.
      const startedAt = Math.min(r.startedAt, t);
      const region = { regionId: r.regionId, status: r.status, startedAt };
      if (t - r.lastConfirmedAt > maxAgeMs) {
        stale.push(region);
        continue;
      }
      // A row "confirmed in the future" (the clock was set back) is no fresher than now.
      desired.set(r.regionId, {
        status: r.status,
        startedAt,
        startedSource: r.startedSource,
        lastConfirmedAt: Math.min(r.lastConfirmedAt, t),
        quiet: QUIET_POLLS_TO_END - 1,
      });
      fresh.push(region);
    }
    // Stale rows are removed now: the journal closes them once, a later restart must not repeat it.
    if (stale.length > 0) void kick();
    return { fresh, stale };
  }

  const toRow = (regionId: string, d: Tracked): StoredAlertState => ({
    regionId,
    status: d.status,
    startedAt: d.startedAt,
    startedSource: d.startedSource,
    lastConfirmedAt: d.lastConfirmedAt,
  });

  async function syncOnce(final: boolean): Promise<void> {
    try {
      if (!loaded) await loadRows();
      const writes: StoredAlertState[] = [];
      for (const [id, d] of desired) {
        const p = persisted.get(id);
        const delta = p ? d.lastConfirmedAt - p.lastConfirmedAt : 0;
        if (
          !p ||
          p.status !== d.status ||
          p.startedAt !== d.startedAt ||
          p.startedSource !== d.startedSource ||
          delta >= confirmEveryMs ||
          (final && delta > 0)
        ) {
          writes.push(toRow(id, d));
        }
      }
      const removes = [...persisted.keys()].filter((id) => !desired.has(id));
      if (writes.length > 0) {
        await store.save(writes);
        for (const w of writes) persisted.set(w.regionId, w);
      }
      if (removes.length > 0) {
        await store.remove(removes);
        for (const id of removes) persisted.delete(id);
      }
      failing = false;
    } catch (err) {
      warn('write', err);
    }
  }

  let loop: Promise<void> | null = null;
  let dirty = false;
  let wantFinal = false;
  /** One writer at a time; a request that arrives meanwhile makes it run once more. */
  function kick(final = false): Promise<void> {
    dirty = true;
    wantFinal ||= final;
    if (loop) return loop;
    const run = (async () => {
      try {
        while (dirty) {
          dirty = false;
          const f = wantFinal;
          wantFinal = false;
          await syncOnce(f);
        }
      } finally {
        loop = null;
      }
    })();
    loop = run;
    return run;
  }

  /** The statuses of the watched regions after a successful poll. Never throws, never waits. */
  function observe(regions: readonly WatchedRegion[], opts: { partial?: boolean } = {}): void {
    const t = now();
    const seen = new Set<string>();
    for (const r of regions) {
      seen.add(r.regionId);
      const d = desired.get(r.regionId);
      if (!isStored(r.status)) {
        // In a partly read answer "quiet" may only mean "that entry was unreadable".
        if (opts.partial) continue;
        if (d && ++d.quiet >= QUIET_POLLS_TO_END) desired.delete(r.regionId);
        continue;
      }
      const start = r.startedAt === null ? null : Math.min(r.startedAt, t);
      if (!d) {
        desired.set(r.regionId, {
          status: r.status,
          startedAt: start ?? t,
          startedSource: start === null ? 'detected' : 'provider',
          lastConfirmedAt: t,
          quiet: 0,
        });
        continue;
      }
      d.status = r.status;
      d.quiet = 0;
      d.lastConfirmedAt = t;
      if (start !== null) {
        // The provider's time only ever moves back: when the earliest alert behind the status ends,
        // the later time is not "the new start" (no rewrite, no re-announcement).
        d.startedAt = d.startedSource === 'provider' ? Math.min(d.startedAt, start) : start;
        d.startedSource = 'provider';
      }
    }
    for (const id of [...desired.keys()]) if (!seen.has(id)) desired.delete(id);
    void kick();
  }

  return {
    restore,
    observe,
    /** Writes what is due now; `final` (shutdown) also writes the latest confirmations. Never rejects. */
    flush: (opts: { final?: boolean } = {}): Promise<void> => kick(opts.final === true),
    /** True while the last attempt to read or write the database failed. */
    failing: (): boolean => failing,
    /** Resolves when no write is running. */
    async idle(): Promise<void> {
      while (loop) await loop;
    },
  };
}
export type AlertStateKeeper = ReturnType<typeof createAlertStateKeeper>;

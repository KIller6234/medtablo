// Queue poller (tasks 7.1-7.2, ADR 0014). The ONLY code that calls a clinic's queue system; boards
// never do. One scheduler tick per second; each enabled organization is due every `intervalSec`
// (+-10 % jitter), with a backoff on errors and a hard cap of requests per minute for the whole
// process. State is in memory. When the normalised block (ok + calls) really changes, the
// organization is told through `changes.touch` AFTER the in-memory state is updated (ADR 0012).
import {
  normalizeCabinet,
  toQueueSettings,
  type PlayerQueue,
  type QueueCall,
  type QueueCheckView,
  type QueueErrorKind,
  type QueueSettings,
  type QueueStatusView,
} from '@medtablo/shared';
import type { PrismaClient } from '../db.js';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';
import { fetchQueue, type QueueFetcher, type QueueFetchError } from './fetcher.js';
import {
  createSuoqProvider,
  type QueueProviderFactory,
  type QueueProviderResult,
} from './provider.js';
import type { SsrfPolicy } from './ssrf.js';
import { listQueueConfigs } from './unscoped.js';
import type { KeyVault } from './vault.js';

export const TICK_MS = 1000;
export const CONFIG_REFRESH_MS = 30_000;
export const MAX_REQUESTS_PER_MINUTE = 240;
export const MAX_CONCURRENT = 4;
/** Manual checks («Перевірити зараз») running at once, process-wide. */
export const MAX_CONCURRENT_CHECKS = 2;
/** Held calls older than max(3 intervals, this) are dropped even when polls keep failing slowly. */
export const MIN_CALLS_TTL_MS = 60_000;
/** Failures in a row after which the held calls are dropped and the block says ok=false. */
export const ERRORS_TO_DOWN = 3;
export const MAX_BACKOFF_MS = 5 * 60_000;
const JITTER = 0.1;
/** Errors that will not fix themselves in seconds: the calls are dropped at once. */
const DEFINITIVE: ReadonlySet<QueueErrorKind> = new Set([
  'unauthorized',
  'forbidden',
  'blocked_url',
  'key_unreadable',
  'not_configured',
  'bad_shape',
]);

type Logger = {
  warn(o: unknown, m?: string): void;
  debug(o: unknown, m?: string): void;
};

export interface QueueServiceOptions {
  db: PrismaClient;
  changes: { touch(organizationId: string): void };
  vault: KeyVault;
  policy: SsrfPolicy;
  fetcher?: QueueFetcher;
  /** Swaps the adapter for another queue system (R1.13); default: SuoqProvider over `fetcher`. */
  providerFactory?: QueueProviderFactory;
  now?: () => number;
  log?: Logger;
  random?: () => number;
  maxPerMinute?: number;
  /** Test seam: only these organizations (a shared test database holds many others). */
  onlyOrganizations?: string[];
  timeoutMs?: number;
  /**
   * ДП-7: false = the organization's access has no queue option (or is closed): nothing is polled
   * and the block is gone from the boards. Default: everybody may.
   */
  allowed?: (organizationId: string) => Promise<boolean>;
}

interface Entry {
  config: QueueSettings;
  keyEnc: string | null;
  /** Identity of config + key: a change resets the state. */
  signature: string;
  nextAt: number;
  failures: number;
  calls: QueueCall[];
  ok: boolean;
  /** When the block (ok + calls) last changed: the `updatedAt` of the player block. */
  changedAt: number;
  json: string;
  lastError: (QueueFetchError & { at: number }) | null;
  lastSuccessAt: number | null;
  skipped: number;
  inFlight: boolean;
  attempted: boolean;
}

export interface QueueCabinetFilter {
  /** `normalizeCabinet` keys of the cabinets of the screen's floor. */
  cabinets: ReadonlySet<string>;
}

/** What the player state builder reads (7.2). */
export interface QueueReader {
  /** undefined = the queue is not enabled (no `queue` key in the state). Sync, in memory. */
  playerQueue(organizationId: string, filter: QueueCabinetFilter | null): PlayerQueue | undefined;
}

export function createQueueService(o: QueueServiceOptions) {
  const now = o.now ?? Date.now;
  const log: Logger = o.log ?? { warn() {}, debug() {} };
  const random = o.random ?? Math.random;
  const fetcher = o.fetcher ?? fetchQueue;
  const makeProvider: QueueProviderFactory =
    o.providerFactory ?? ((source) => createSuoqProvider(source, fetcher));
  const maxPerMinute = o.maxPerMinute ?? MAX_REQUESTS_PER_MINUTE;
  const entries = new Map<string, Entry>();
  /** Bumped by every reload of an organization: a slower full refresh must not overwrite it. */
  const epochs = new Map<string, number>();
  const sent: number[] = [];
  const pending = new Set<Promise<unknown>>();
  let lastLoad = -Infinity;
  let timer: NodeJS.Timeout | null = null;
  let stopped = true;
  /** Set by stop(): nothing new may start after it (tests that call `tick()` directly never start). */
  let closed = false;
  let checksRunning = 0;
  let lastCapWarn = -Infinity;

  const jittered = (ms: number) => ms * (1 + (random() * 2 - 1) * JITTER);
  const blockJson = (e: Pick<Entry, 'ok' | 'calls'>) =>
    JSON.stringify({ ok: e.ok, calls: e.calls });

  function apply(id: string, queue: unknown): void {
    const config = toQueueSettings(queue);
    const keyEnc =
      queue &&
      typeof queue === 'object' &&
      typeof (queue as { keyEnc?: unknown }).keyEnc === 'string'
        ? ((queue as { keyEnc: string }).keyEnc as string)
        : null;
    const old = entries.get(id);
    if (!config.enabled) {
      entries.delete(id);
      // The block disappears from the boards of this organization.
      if (old) o.changes.touch(id);
      return;
    }
    const signature = JSON.stringify([
      config.url,
      config.listField,
      config.ticketField,
      config.cabinetField,
      keyEnc,
    ]);
    if (old && old.signature === signature) {
      // Only the interval (or nothing) changed: keep the state, re-time the next poll.
      if (old.config.intervalSec !== config.intervalSec) {
        old.config = config;
        old.nextAt = Math.min(old.nextAt, now() + config.intervalSec * 1000);
      }
      return;
    }
    // New or changed source: old calls came from somewhere else and must not stay on the boards.
    const entry: Entry = {
      config,
      keyEnc,
      signature,
      nextAt: now(),
      failures: 0,
      calls: [],
      ok: false,
      changedAt: now(),
      json: '',
      lastError: null,
      lastSuccessAt: null,
      skipped: 0,
      inFlight: false,
      attempted: false,
    };
    entry.json = blockJson(entry);
    entries.set(id, entry);
    // A running poll of the previous source finishes into the void (it checks the identity).
    if (old && old.json !== entry.json) o.changes.touch(id);
  }

  /** Asks the access only for organizations that really have the queue switched on. */
  async function permitted(r: { organizationId: string; queue: unknown }): Promise<boolean> {
    if (!o.allowed || !toQueueSettings(r.queue).enabled) return true;
    try {
      return await o.allowed(r.organizationId);
    } catch (err) {
      // The access cannot be read: keep the previous behaviour for this pass, do not stop polling.
      log.warn({ err: (err as Error).name }, 'queue: could not read the access options');
      return true;
    }
  }

  async function loadAll(): Promise<void> {
    const before = new Map(epochs);
    const rows = await listQueueConfigs(o.db, o.onlyOrganizations);
    lastLoad = now();
    const ids = new Set(rows.map((r) => r.organizationId));
    for (const r of rows) {
      if ((epochs.get(r.organizationId) ?? 0) !== (before.get(r.organizationId) ?? 0)) continue;
      apply(r.organizationId, (await permitted(r)) ? r.queue : null);
    }
    for (const id of [...entries.keys()]) {
      if (!ids.has(id) && (o.onlyOrganizations ? o.onlyOrganizations.includes(id) : true)) {
        entries.delete(id);
      }
    }
  }

  /** After a settings save (inside the same request): re-read this organization now. */
  async function reload(organizationId: string): Promise<void> {
    epochs.set(organizationId, (epochs.get(organizationId) ?? 0) + 1);
    // The same read as the full load: a deleted organization has no row, so it is not polled again.
    const [row] = await listQueueConfigs(o.db, [organizationId]);
    apply(
      organizationId,
      (await permitted({ organizationId, queue: row?.queue ?? null }))
        ? (row?.queue ?? null)
        : null,
    );
  }

  function failureOf(e: Entry, error: QueueFetchError): number {
    e.failures++;
    e.lastError = { ...error, at: now() };
    e.skipped = 0;
    log.debug(
      { kind: error.kind, httpStatus: error.httpStatus, failures: e.failures },
      'queue poll failed',
    );
    if (DEFINITIVE.has(error.kind) || e.failures >= ERRORS_TO_DOWN) {
      e.ok = false;
      e.calls = [];
    }
    const base = e.config.intervalSec * 1000;
    let wait = Math.min(MAX_BACKOFF_MS, base * 2 ** Math.max(0, e.failures - 1));
    if (error.retryAfterSec) wait = Math.max(wait, error.retryAfterSec * 1000);
    if (DEFINITIVE.has(error.kind)) wait = Math.max(wait, 30_000);
    return jittered(wait);
  }

  /** Tells the boards when the block (ok + calls) really changed. */
  function commit(id: string, e: Entry): void {
    const json = blockJson(e);
    if (json === e.json) return;
    e.json = json;
    e.changedAt = now();
    o.changes.touch(id);
  }

  /**
   * A stale invitation is worse than none: calls held through failures live at most
   * max(3 intervals, 60 s) after the last good answer, whatever the backoff does.
   */
  function expireStale(id: string, e: Entry): void {
    if (!e.ok || e.lastSuccessAt === null) return;
    const ttl = Math.max(3 * e.config.intervalSec * 1000, MIN_CALLS_TTL_MS);
    if (now() - e.lastSuccessAt <= ttl) return;
    e.ok = false;
    e.calls = [];
    commit(id, e);
  }

  async function pollOne(id: string): Promise<void> {
    const e = entries.get(id);
    if (!e || e.inFlight) return;
    e.inFlight = true;
    e.attempted = true;
    sent.push(now());
    let wait: number;
    try {
      let key: string | null = null;
      let error: QueueFetchError | null = null;
      if (e.keyEnc) {
        key = o.vault.decrypt(id, e.keyEnc);
        if (key === null) error = { kind: 'key_unreadable' };
      }
      const res = error
        ? ({ kind: 'error', error } as const)
        : await makeProvider({
            url: e.config.url,
            key,
            policy: o.policy,
            listField: e.config.listField,
            ticketField: e.config.ticketField,
            cabinetField: e.config.cabinetField,
            ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
          }).fetchCalls();
      // The settings changed while the request was in flight: the answer is about another source.
      if (entries.get(id) !== e || closed) return;
      if (res.kind === 'ok') {
        e.failures = 0;
        e.ok = true;
        e.calls = res.calls;
        e.skipped = res.skipped;
        e.lastSuccessAt = now();
        wait = jittered(e.config.intervalSec * 1000);
      } else {
        wait = failureOf(e, res.error);
      }
      e.nextAt = now() + wait;
      commit(id, e);
    } catch (err) {
      // Never reached by design (the fetcher and extractCalls do not throw); a bug must not stop the loop.
      log.warn({ err: (err as Error).name }, 'queue poll crashed');
      if (entries.get(id) === e) e.nextAt = now() + MAX_BACKOFF_MS;
    } finally {
      e.inFlight = false;
    }
  }

  /** One scheduler step: start the polls that are due, within the concurrency and rate caps. */
  function runDue(): void {
    if (closed) return;
    for (const [id, e] of entries) expireStale(id, e);
    const t = now();
    while (sent.length > 0 && t - sent[0]! >= 60_000) sent.shift();
    let running = [...entries.values()].filter((e) => e.inFlight).length;
    const due = [...entries.entries()]
      .filter(([, e]) => !e.inFlight && e.nextAt <= t)
      .sort((a, b) => a[1].nextAt - b[1].nextAt);
    for (const [id] of due) {
      if (running >= MAX_CONCURRENT) break;
      if (sent.length >= maxPerMinute) {
        if (t - lastCapWarn >= 60_000) {
          lastCapWarn = t;
          log.warn({ cap: maxPerMinute }, 'queue: request cap per minute reached, polls postponed');
        }
        break;
      }
      running++;
      const p = pollOne(id);
      pending.add(p);
      void p.finally(() => pending.delete(p));
    }
  }

  async function tick(): Promise<void> {
    if (closed) return;
    if (now() - lastLoad >= CONFIG_REFRESH_MS) {
      try {
        await loadAll();
      } catch (err) {
        lastLoad = now() - CONFIG_REFRESH_MS + 5_000; // try again soon, not every second
        log.warn({ err: (err as Error).name }, 'queue: reading the settings failed');
      }
    }
    if (closed) return; // stop() came while the settings were being read
    runDue();
  }

  function schedule(): void {
    if (stopped) return;
    timer = setTimeout(() => {
      timer = null;
      void tick()
        .catch((err: unknown) => log.warn({ err: (err as Error).name }, 'queue: tick failed'))
        .finally(schedule);
    }, TICK_MS);
    timer.unref();
  }

  const iso = (ms: number) => new Date(ms).toISOString();

  return {
    async start(): Promise<void> {
      if (!stopped) return;
      stopped = false;
      closed = false;
      try {
        await loadAll();
      } catch (err) {
        log.warn({ err: (err as Error).name }, 'queue: reading the settings failed');
      }
      schedule();
    },
    async stop(): Promise<void> {
      stopped = true;
      closed = true;
      if (timer) clearTimeout(timer);
      timer = null;
      await Promise.allSettled([...pending]);
    },
    reload,
    loadAll,
    /** Test seam: one scheduler step without a timer. */
    tick,
    /** Test seam: poll one organization now, ignoring the schedule. */
    async pollNow(organizationId: string): Promise<void> {
      await pollOne(organizationId);
    },
    /** Waits for the polls in flight (tests, shutdown). */
    async idle(): Promise<void> {
      await Promise.allSettled([...pending]);
    },
    playerQueue(
      organizationId: string,
      filter: QueueCabinetFilter | null,
    ): PlayerQueue | undefined {
      const e = entries.get(organizationId);
      if (!e) return undefined;
      const calls = filter
        ? e.calls.filter((c) => {
            const key = normalizeCabinet(c.cabinet);
            return key !== '' && filter.cabinets.has(key);
          })
        : e.calls;
      return { ok: e.ok, updatedAt: iso(e.changedAt), calls: calls.map((c) => ({ ...c })) };
    },
    statusFor(organizationId: string): QueueStatusView {
      const e = entries.get(organizationId);
      const lastError = e?.lastError
        ? {
            kind: e.lastError.kind,
            ...(e.lastError.httpStatus !== undefined ? { httpStatus: e.lastError.httpStatus } : {}),
            ...(e.lastError.retryAfterSec !== undefined
              ? { retryAfterSec: e.lastError.retryAfterSec }
              : {}),
            at: iso(e.lastError.at),
          }
        : null;
      return {
        status: !e
          ? 'off'
          : !e.attempted
            ? 'starting'
            : e.ok && e.failures === 0
              ? 'ok'
              : e.ok
                ? 'degraded'
                : 'down',
        consecutiveErrors: e?.failures ?? 0,
        lastError,
        lastSuccessAt: e?.lastSuccessAt != null ? iso(e.lastSuccessAt) : null,
        nextAttemptAt: e && e.attempted ? iso(e.nextAt) : null,
        callsCount: e?.calls.length ?? 0,
        skipped: e?.skipped ?? 0,
        serverTime: iso(now()),
      };
    },
    /**
     * «Перевірити зараз»: one request with the SAVED settings and key. Does not touch the live
     * state, the schedule or the boards. Never throws; the answer holds kinds and numbers only.
     */
    async check(organizationId: string): Promise<QueueCheckView> {
      const started = now();
      const empty = { rawCount: 0, skipped: 0, fieldsSeen: [], calls: [] };
      const failed = (error: QueueFetchError): QueueCheckView => ({
        ok: false,
        durationMs: Math.max(0, now() - started),
        ...(error.httpStatus !== undefined ? { httpStatus: error.httpStatus } : {}),
        error: {
          kind: error.kind,
          ...(error.retryAfterSec !== undefined ? { retryAfterSec: error.retryAfterSec } : {}),
        },
        ...empty,
      });
      const stored = await forOrganization(o.db, organizationId, NOOP_HOOKS).settings.findFirst({
        select: { queue: true },
      });
      const config = toQueueSettings(stored?.queue);
      if (config.url === '') return failed({ kind: 'not_configured' });
      const keyEnc = (stored?.queue as { keyEnc?: unknown } | null)?.keyEnc;
      let key: string | null = null;
      if (typeof keyEnc === 'string') {
        key = o.vault.decrypt(organizationId, keyEnc);
        if (key === null) return failed({ kind: 'key_unreadable' });
      }
      // Checks share the process-wide budget with the polls and have a concurrency cap of their own:
      // a few organizations pressing the button cannot starve the polling of the others.
      const t = now();
      while (sent.length > 0 && t - sent[0]! >= 60_000) sent.shift();
      if (checksRunning >= MAX_CONCURRENT_CHECKS || sent.length >= maxPerMinute) {
        return failed({ kind: 'throttled' });
      }
      sent.push(t);
      checksRunning++;
      let res: QueueProviderResult;
      try {
        res = await makeProvider({
          url: config.url,
          key,
          policy: o.policy,
          listField: config.listField,
          ticketField: config.ticketField,
          cabinetField: config.cabinetField,
          ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
        }).fetchCalls();
      } finally {
        checksRunning--;
      }
      if (res.kind === 'error') return failed(res.error);
      return {
        ok: true,
        durationMs: Math.max(0, now() - started),
        httpStatus: res.httpStatus,
        error: null,
        rawCount: res.rawCount,
        skipped: res.skipped,
        fieldsSeen: res.fieldsSeen,
        calls: res.calls,
      };
    },
  };
}
export type QueueService = ReturnType<typeof createQueueService>;

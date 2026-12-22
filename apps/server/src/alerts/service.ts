// Air-raid alert service (ADR 0013 kept parts, ADR 0015). The ONLY poller of Ukraine Alarm; boards
// never call it. Responsibilities, each tested in service.test.ts:
//  - ONE `GET /api/v3/alerts` per interval serves every organization (the answer lists every region
//    with an alert), behind a process-wide governor of N requests per rolling minute (default 2);
//  - one derived snapshot in memory (`ingest` is the single evaluation entry: poll today, a webhook
//    later); adaptive interval (429 -> x2 until 10 good polls), backoff on errors, snapshot-age guard;
//  - a state per organization (level, since, source, clearedAt, data flag, map) that the state
//    builder reads; when it changes the organization is told through `changes.touch` AFTER the
//    in-memory state is updated (writers without a request must touch, ADR 0012 amendment 7);
//  - alert start / change / end go to the AuditLog (also for the test mode of 6.6);
//  - a running alert is never dropped because the feed failed (better one alarm too many), except
//    after `holdMaxMs` without any confirmation: then it ends with reason "stale";
//  - the statuses of the watched regions are kept in the database (state-keeper.ts, R2.2, ADR 0039):
//    after a restart the last known alert is shown at once and only for 30 minutes unless a poll
//    confirms it; the first poll after a restart decides whether it is still on.
import {
  ALERT_NO_DATA_SLOTS,
  ALERT_OBLAST_REGION_IDS,
  ALERT_TEST_MAX_MS,
  OBLAST_COUNT,
  computeLevel,
  testOutranks,
  NO_ALERT,
  toAlertSettings,
  type AlertLevel,
  type AlertSettings,
  type AlertStatusChar,
  type PlayerAlert,
  type TestLevel,
} from '@medtablo/shared';
import type { AuditWriter } from '../audit/index.js';
import type { PrismaClient } from '../db.js';
import { backoffMs, createLoop, type Loop } from '../jobs/poller.js';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';
import { createRequestBudget, type RequestBudget } from './budget.js';
import { derive, type Derived } from './derive.js';
import type { AlertSnapshot } from './normalize.js';
import { regionBelongsToOblast } from './regions/regions.js';
import { baselineOf, keyOf, sinceOf, watchedRegionIds } from './restore.js';
import {
  RESTORE_MAX_AGE_MS,
  createAlertStateKeeper,
  type AlertStateKeeper,
  type AlertStateStore,
  type RestoredRegion,
} from './state-keeper.js';
import { listAlertConfigs } from './unscoped.js';
import type { AlertsClient, UpstreamError, UpstreamErrorKind, UpstreamResult } from './upstream.js';

export const HOLD_MAX_MS = 2 * 3_600_000;
/**
 * After a restart the restored alert is shown for at most this long unless a poll confirms it (owner,
 * R2.2). Together with the age limit of the stored state (state-keeper.ts) this bounds how long
 * an unconfirmed alert can be on the boards.
 */
export const RESTORE_TRUST_MS = 30 * 60_000;
/** After this many failures in a row the data is "no data" (docs/ALERTS.md). A 429 does not count. */
export const ERRORS_TO_NO_DATA = 3;
/** A map-only change (another oblast) reaches an organization's boards at most this often. */
export const MAP_TOUCH_MIN_MS = 60_000;
/** Default polling interval and its ceiling (config clamps the setting to 20-300 s). */
export const DEFAULT_INTERVAL_MS = 30_000;
export const MAX_INTERVAL_MS = 300_000;
/**
 * The snapshot is data only while younger than 3 effective intervals, held between 3 and 5 min
 * (and never shorter than one interval plus a minute, for slow configured intervals).
 */
export const SNAPSHOT_MAX_AGE_MIN_MS = 3 * 60_000;
export const SNAPSHOT_MAX_AGE_CAP_MS = 5 * 60_000;
export const SNAPSHOT_MAX_AGE_INTERVALS = 3;
/** This many 429 answers in a row: the snapshot is no longer data. */
export const RATE_LIMITS_TO_NO_DATA = 2;
/** After a 429 the interval doubles until this many polls in a row succeed. */
export const OK_POLLS_TO_RESTORE = 10;
/** 429: wait at least this long (the provider says "wait 60 seconds"), at most MAX_WAIT_MS. */
export const RATE_LIMIT_MIN_WAIT_MS = 60_000;
export const MAX_WAIT_MS = 300_000;
/** A rejected key is retried only this often (hammering a wrong key can get it blocked). */
export const AUTH_RETRY_MS = 300_000;
/** Backoff base for plain errors: 30, 60, 120, 240 s, then 5 min. */
const ERROR_BACKOFF_BASE_MS = 30_000;
/** No upstream call may block a polling cycle longer than this, whatever the client does. */
export const REQUEST_DEADLINE_MS = 15_000;

export type AlertsStatus = 'starting' | 'no_token' | 'idle' | 'ok' | 'degraded' | 'no_data';

export interface AlertsHealth {
  status: AlertsStatus;
  /** true while the snapshot is fresh enough to show on the map. */
  hasData: boolean;
  consecutiveErrors: number;
  /** Last failure (kept after recovery, with its time); never contains upstream text or the key. */
  lastError: {
    kind: UpstreamErrorKind;
    httpStatus?: number;
    retryAfterSec?: number;
    at: string;
  } | null;
  lastSuccessAt: string | null;
  nextAttemptAt: string | null;
  /** Seconds between polls right now (doubled after a 429). */
  effectiveIntervalSec: number;
  /** Distinct region ids of the last answer that the region list does not know. */
  unknownRegions: number;
  /** Non-AIR alerts of the last answer by type (never shown, for the admin). */
  ignoredTypes: Record<string, number>;
  /** Age of the snapshot, seconds; null = none yet. */
  snapshotAgeSec: number | null;
  /**
   * The alert state could not be read from / written to the database lately (R2.2). A flag only,
   * never the error. For the operator's view; it is not part of what a clinic is shown.
   */
  stateStorageFailing?: boolean;
}

export interface TestActor {
  actor: string;
  userId?: string;
  ip?: string;
}

type Logger = {
  info(o: unknown, m?: string): void;
  warn(o: unknown, m?: string): void;
  error(o: unknown, m?: string): void;
  debug(o: unknown, m?: string): void;
};

export interface AlertsServiceOptions {
  db: PrismaClient;
  /**
   * null = no key (UKRAINEALARM_TOKEN unset): nothing is requested, status `no_token`. A function is
   * asked every time (СА-12, ADR 0048: the key may be changed in the superadmin while running); the
   * loop then runs even without a key at the start, and says `no_token` until one appears.
   */
  client: AlertsClient | null | (() => AlertsClient | null);
  changes: { touch(organizationId: string): void };
  audit: Pick<AuditWriter, 'write'>;
  now?: () => number;
  log?: Logger;
  budget?: RequestBudget;
  /** Base polling interval (config: 20-300 s). */
  intervalMs?: number;
  /** Whole-oblast promotion (default on; UKRAINEALARM_PROMOTE_OBLAST). */
  promoteOblast?: boolean;
  holdMaxMs?: number;
  /** Test seam: how long a test alert lasts (default ALERT_TEST_MAX_MS). */
  testMaxMs?: number;
  /** Test seam: the cycle-level cap on one upstream call (default REQUEST_DEADLINE_MS). */
  requestDeadlineMs?: number;
  /** Test seam: only these organizations (a shared test database holds many others). */
  onlyOrganizations?: string[];
  /**
   * Where the alert state is kept between restarts (R2.2). `null`/absent: kept in memory only (the
   * default, so the many tests that share a database do not share alert rows).
   */
  stateStore?: AlertStateStore | null;
  /** Test seams of the restore: the age of the stored state, the trust window, the write interval. */
  restore?: { maxAgeMs?: number; trustMs?: number; confirmEveryMs?: number };
}

interface Snapshot {
  derived: Derived;
  map: string;
  at: number;
}

interface OrgEntry {
  config: AlertSettings;
  test: { level: TestLevel; until: number } | null;
  level: AlertLevel;
  source: 'api' | 'test';
  since: number | null;
  clearedAt: number | null;
  data: boolean;
  map: string | null;
  /** The level the API alone says (held through failures). */
  apiLevel: AlertLevel;
  /** When the provider says the alert behind `apiLevel` began (epoch ms); null = it does not say. */
  apiStart: number | null;
  /** `apiLevel` was restored from the database and no poll has judged it yet. */
  fromRestore: boolean;
  /** Region the apiLevel was computed for: a held level does not survive a region change. */
  apiKey: string;
  /** Poll number that first answered without a running alert; the next quiet poll ends it. */
  quietSince: number | null;
  /** The real (API) level as last journaled or shown: lets a change hidden by a test be recorded. */
  apiSeen: AlertLevel;
  json: string;
  /** Block without the map: a change in it is announced at once. */
  ownJson: string;
  /** Bumped by every settings change (reload); loadConfigs must not overwrite a newer config. */
  ver: number;
  touchedAt: number;
}

const SYSTEM = { actor: 'system' } as const;

/** Slots the demo map of the test mode paints (an invented picture, shown only under «ТЕСТ»). */
const DEMO_RED = [3, 4, 7, 21];
const DEMO_YELLOW = [14, 19, 22, 26];

/** 27 characters: some oblasts red, some yellow, the clinic's own = the tested level. */
function demoMap(oblast: number | null, level: TestLevel): string {
  return Array.from({ length: OBLAST_COUNT }, (_, i) => {
    if (i === oblast) return level === 'red' ? 'R' : 'Y';
    if (ALERT_NO_DATA_SLOTS.includes(i)) return 'U';
    return DEMO_RED.includes(i) ? 'R' : DEMO_YELLOW.includes(i) ? 'Y' : 'N';
  }).join('');
}

export function createAlertsService(o: AlertsServiceOptions) {
  const now = o.now ?? Date.now;
  const log: Logger = o.log ?? { info() {}, warn() {}, error() {}, debug() {} };
  const baseIntervalMs = Math.min(MAX_INTERVAL_MS, o.intervalMs ?? DEFAULT_INTERVAL_MS);
  const holdMaxMs = o.holdMaxMs ?? HOLD_MAX_MS;
  const budget = o.budget ?? createRequestBudget({ now });
  const clientSource = o.client;
  const dynamicClient = typeof clientSource === 'function';
  /** The key of this moment; every use below asks again. */
  const currentClient = (): AlertsClient | null =>
    typeof clientSource === 'function' ? clientSource() : clientSource;

  const keeper: AlertStateKeeper | null = o.stateStore
    ? createAlertStateKeeper({
        store: o.stateStore,
        now,
        log,
        ...(o.restore?.confirmEveryMs !== undefined
          ? { confirmEveryMs: o.restore.confirmEveryMs }
          : {}),
        maxAgeMs: o.restore?.maxAgeMs ?? RESTORE_MAX_AGE_MS,
      })
    : null;
  const restoreTrustMs = o.restore?.trustMs ?? RESTORE_TRUST_MS;
  /** The state read from the database at start, until the first poll answers (then it is history). */
  let restored: ReadonlyMap<string, RestoredRegion> | null = null;
  /** The restored alerts may be shown without a confirmation until this time. */
  let restoredUntil: number | null = null;
  let restoreTimer: NodeJS.Timeout | undefined;
  /** The last answer had unreadable entries: "no alert" in it is weaker evidence. */
  let lastAnswerPartial = false;
  /** The settings of the clinics were read at least once (before that nothing is "watched"). */
  let configsLoaded = false;

  const requestDeadlineMs = o.requestDeadlineMs ?? REQUEST_DEADLINE_MS;
  /** Defence in depth: the client has its own deadline, this one guarantees the cycle returns. */
  async function bounded(p: Promise<UpstreamResult>): Promise<UpstreamResult> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<UpstreamResult>((resolve) => {
      timer = setTimeout(
        () => resolve({ kind: 'error', error: { kind: 'timeout' } }),
        requestDeadlineMs,
      );
    });
    p.catch(() => undefined);
    try {
      return await Promise.race([p, late]);
    } catch {
      return { kind: 'error', error: { kind: 'network' } };
    } finally {
      clearTimeout(timer);
    }
  }

  const testMaxMs = o.testMaxMs ?? ALERT_TEST_MAX_MS;
  const testTimers = new Map<string, NodeJS.Timeout>();
  const clearTestTimer = (id: string) => {
    const timer = testTimers.get(id);
    if (timer) clearTimeout(timer);
    testTimers.delete(id);
  };
  function expireTest(id: string, until: number): void {
    testTimers.delete(id);
    const e = entries.get(id);
    if (!e?.test || e.test.until !== until) return; // replaced or ended meanwhile
    try {
      evaluate(id, e, SYSTEM, false, true);
    } catch (err) {
      log.warn({ err: (err as Error).name }, 'alerts: could not end the test mode');
    }
  }

  const entries = new Map<string, OrgEntry>();
  const loading = new Map<string, Promise<OrgEntry>>();
  let snapshot: Snapshot | null = null;
  /** Counts successful polls (an alert ends only after two of them in a row without it). */
  let pollSeq = 0;
  let rateLimited = 0;
  let expiryTimer: NodeJS.Timeout | undefined;
  /** Unknown region ids already logged (once per id). */
  const loggedUnknown = new Set<string>();

  // ---- health -----------------------------------------------------------------------------
  let attempted = false;
  /** Consecutive failed polls, a 429 not counted (it is not "the feed is broken"). */
  let failures = 0;
  /** The last poll failed (any kind): the status is not `ok` until a poll succeeds. */
  let lastPollFailed = false;
  let lastFailure: UpstreamError | null = null;
  let lastError: AlertsHealth['lastError'] = null;
  let lastSuccessAt: number | null = null;
  let nextAttemptAt: number | null = null;
  let anyActive = false;
  let lastStatus: AlertsStatus | null = null;
  /** After a 429 the interval doubles until OK_POLLS_TO_RESTORE polls in a row succeed. */
  let slowMode = false;
  let okInSlowMode = 0;

  const effectiveIntervalMs = () =>
    slowMode ? Math.min(MAX_INTERVAL_MS, baseIntervalMs * 2) : baseIntervalMs;
  const maxAgeMs = () => {
    const i = effectiveIntervalMs();
    return Math.max(
      SNAPSHOT_MAX_AGE_MIN_MS,
      Math.min(SNAPSHOT_MAX_AGE_CAP_MS, SNAPSHOT_MAX_AGE_INTERVALS * i),
      i + 60_000,
    );
  };
  const authFailed = () => lastFailure?.kind === 'auth';
  const starved = () => rateLimited >= RATE_LIMITS_TO_NO_DATA;

  // A snapshot from before a long idle period (nobody had a region) must never look fresh.
  const hasData = () =>
    snapshot !== null &&
    now() - snapshot.at <= maxAgeMs() &&
    failures < ERRORS_TO_NO_DATA &&
    !starved() &&
    !authFailed();

  function status(): AlertsStatus {
    if (!currentClient()) return 'no_token';
    if (!attempted) return 'starting';
    if (!anyActive) return 'idle';
    if (!lastPollFailed) return 'ok';
    return failures >= ERRORS_TO_NO_DATA || starved() || authFailed() ? 'no_data' : 'degraded';
  }

  function testUntil(id: string): string | null {
    const until = entries.get(id)?.test?.until;
    return until === undefined ? null : new Date(until).toISOString();
  }

  function health(): AlertsHealth {
    return { ...healthBase(), stateStorageFailing: keeper?.failing() ?? false };
  }

  function healthBase(): Omit<AlertsHealth, 'stateStorageFailing'> {
    const s = status();
    return {
      status: s,
      hasData: currentClient() !== null && (s === 'ok' || s === 'degraded') && hasData(),
      consecutiveErrors: failures,
      lastError,
      lastSuccessAt: lastSuccessAt === null ? null : new Date(lastSuccessAt).toISOString(),
      nextAttemptAt: nextAttemptAt === null ? null : new Date(nextAttemptAt).toISOString(),
      effectiveIntervalSec: Math.round(effectiveIntervalMs() / 1000),
      unknownRegions: snapshot?.derived.unknownRegions.length ?? 0,
      ignoredTypes: snapshot ? { ...snapshot.derived.ignoredTypes } : {},
      snapshotAgeSec:
        snapshot === null ? null : Math.max(0, Math.round((now() - snapshot.at) / 1000)),
    };
  }

  function noteFailure(error: UpstreamError): void {
    lastError = { ...error, at: new Date(now()).toISOString() };
    // Kind and status code only: never the answer's text, never a header.
    log.debug({ kind: error.kind, httpStatus: error.httpStatus }, 'alerts request failed');
  }

  function logStatusChange(): void {
    const s = status();
    if (s === lastStatus) return;
    const prev = lastStatus;
    lastStatus = s;
    const level = s === 'ok' || s === 'idle' || s === 'starting' ? 'info' : 'warn';
    log[level](
      { from: prev, to: s, kind: lastError?.kind, httpStatus: lastError?.httpStatus, failures },
      'alerts status changed',
    );
  }

  // ---- per-organization state ---------------------------------------------------------------
  /** A test with no real alert behind it shows the demo map (never stored, never journaled). */
  const demoOf = (e: OrgEntry): string | null =>
    e.source === 'test' && e.level !== 'none' && e.apiLevel === 'none'
      ? demoMap(e.config.oblast, e.level)
      : null;

  const blockOf = (e: OrgEntry): PlayerAlert => ({
    level: e.level,
    since: e.since === null ? null : new Date(e.since).toISOString(),
    source: e.source,
    data: demoOf(e) !== null || e.data,
    oblast: e.config.oblast,
    map: demoOf(e) ?? (e.data ? e.map : null),
    clearedAt: e.clearedAt === null ? null : new Date(e.clearedAt).toISOString(),
    siren: e.config.siren,
    sirenSeconds: e.config.sirenSeconds,
    showMap: e.config.showMap,
  });

  /**
   * Journal writes still running: the tail of each organization's chain. One organization's rows are
   * written one after another, so `createdAt` follows the order of the events; an entry is removed
   * when its chain drains.
   */
  const journal = new Map<string, Promise<void>>();

  function record(
    id: string,
    action: 'alert_start' | 'alert_change' | 'alert_end',
    details: Record<string, unknown>,
    who: TestActor,
  ): void {
    const entry: Parameters<AuditWriter['write']>[0] = {
      organizationId: id,
      actorType: who === SYSTEM ? 'system' : 'client',
      actor: who.actor,
      ...(who.userId ? { userId: who.userId } : {}),
      ...(who.ip ? { ip: who.ip } : {}),
      action,
      entity: 'alert',
      details,
    };
    // Nobody waits here: a slow or failing journal must not delay the poller or the boards.
    const next: Promise<void> = (journal.get(id) ?? Promise.resolve())
      .then(() => o.audit.write(entry))
      .catch((err: unknown) => {
        log.warn({ err: (err as Error).name }, 'alerts: could not write the journal');
      })
      .finally(() => {
        if (journal.get(id) === next) journal.delete(id);
      });
    journal.set(id, next);
  }

  function freshEntry(config: AlertSettings): OrgEntry {
    const e: OrgEntry = {
      config,
      test: null,
      level: 'none',
      source: 'api',
      since: null,
      clearedAt: null,
      data: false,
      map: null,
      apiLevel: 'none',
      apiStart: null,
      fromRestore: false,
      apiKey: '',
      quietSince: null,
      apiSeen: 'none',
      json: '',
      ownJson: '',
      ver: 0,
      touchedAt: 0,
    };
    // After a restart, before the first poll: the alert that was on is still on. Set directly, with
    // no journal row and no announcement: it is the same alert, not a new one.
    const base = restored ? baselineOf(config, restored) : null;
    if (base) {
      e.apiLevel = e.apiSeen = e.level = base.level;
      // Never later than now (the clock may have been set back since the row was written).
      e.apiStart = e.since = Math.min(base.startedAt, now());
      e.fromRestore = true;
      e.apiKey = keyOf(config);
      // The first successful poll after a restart decides at once (no second quiet poll needed).
      e.quietSince = pollSeq;
    }
    return e;
  }

  /**
   * Recomputes one organization from the cached upstream data, its settings and its test state,
   * records start/change/end events and tells the boards when the player block changed.
   * `silent`: the entry is being created by the very state build that will read it.
   */
  function evaluate(
    id: string,
    e: OrgEntry,
    who: TestActor = SYSTEM,
    silent = false,
    expireTest = false,
  ): void {
    const t = now();
    let reason: string | undefined;
    // Test mode ends by itself (a forgotten test must not stay on the boards); the timer and every
    // cycle check it, a restart forgets it (ADR 0013).
    if (e.test && (expireTest || t >= e.test.until)) {
      e.test = null;
      reason = 'test_expired';
    }
    const cfg = e.config;
    const key = keyOf(cfg);
    if (cfg.oblast === null) {
      e.apiLevel = 'none';
      e.apiKey = key;
      e.data = false;
      e.map = null;
    } else if (hasData() && snapshot) {
      const oblastId = ALERT_OBLAST_REGION_IDS[cfg.oblast] ?? null;
      // A slot the provider does not cover (Sevastopol) never has an alert.
      const oblastStatus: AlertStatusChar =
        oblastId === null ? 'N' : snapshot.derived.statusOf(oblastId);
      // A stored selection that is unknown to the region list, or does not belong to the oblast
      // (a manual edit, a refreshed list), is ignored: the oblast decides, never a wrong override.
      const regionId =
        cfg.regionId && regionBelongsToOblast(cfg.regionId, cfg.oblast) ? cfg.regionId : null;
      const next = computeLevel({
        oblast: oblastStatus,
        regionId,
        region: regionId ? snapshot.derived.statusOf(regionId) : null,
        partialAsYellow: cfg.partialAsYellow,
      });
      // Raise at once; end only when a SECOND successful poll still says nothing (one empty or
      // truncated answer must not show "Відбій"). A settings change applies at once. A restored
      // alert has `quietSince` set at the restart, so the FIRST poll after it already ends it.
      if (next === 'none' && e.apiLevel !== 'none' && e.apiKey === key) {
        // A restored alert ends with the first clean answer; a partly read one proves nothing, so
        // it waits for one more (residual risk: docs/ALERTS.md).
        if (e.fromRestore && lastAnswerPartial) e.quietSince = pollSeq;
        e.quietSince ??= pollSeq;
        if (pollSeq > e.quietSince) {
          e.apiLevel = 'none';
          e.quietSince = null;
        }
      } else {
        e.apiLevel = next;
        e.quietSince = null;
      }
      e.apiKey = key;
      e.fromRestore = false;
      if (next !== 'none') {
        const drivingId = regionId ?? oblastId;
        e.apiStart = drivingId === null ? null : snapshot.derived.startOf(drivingId);
      }
      e.data = true;
      e.map = snapshot.map;
    } else {
      e.data = false;
      e.map = null;
      // Hold a running alert through failures (never drop on silence), but only for the same
      // region settings and only for a bounded time.
      // After a restart that has no poll yet, the time limit counts from the restart (R2.2).
      const holdable =
        e.apiLevel !== 'none' &&
        e.apiKey === key &&
        (lastSuccessAt !== null
          ? t - lastSuccessAt <= holdMaxMs
          : restoredUntil !== null && t <= restoredUntil);
      if (e.apiLevel !== 'none' && !holdable && e.apiKey === key) reason = 'stale';
      if (!holdable) e.apiLevel = 'none';
      e.apiKey = key;
      // `quietSince` stays: an outage must not forget the first all-clear, or a flaky feed renews
      // the hold with every success and the alert never ends.
    }

    // The more severe wins: a test never LOWERS a real alert, and on equal severity the real one
    // is shown as real (no "ТЕСТ" mark over a real alert).
    // A real change that a more severe test hides from the boards is still part of the history:
    // otherwise the journal would lose a real alert that began or ended during a test.
    if (e.test !== null && testOutranks(e.test.level, e.apiLevel) && e.apiLevel !== e.apiSeen) {
      record(
        id,
        e.apiSeen === 'none' ? 'alert_start' : e.apiLevel === 'none' ? 'alert_end' : 'alert_change',
        {
          source: 'api',
          level: e.apiLevel,
          from: e.apiSeen,
          oblast: cfg.oblast,
          hiddenByTest: true,
          ...(cfg.regionId ? { regionId: cfg.regionId } : {}),
        },
        SYSTEM,
      );
    }
    e.apiSeen = e.apiLevel;
    const testWins = e.test !== null && testOutranks(e.test.level, e.apiLevel);
    const level: AlertLevel = testWins ? e.test!.level : e.apiLevel;
    const source: 'api' | 'test' = testWins ? 'test' : 'api';
    const prevLevel = e.level;
    const prevSource = e.source;
    if (level !== prevLevel || (level !== 'none' && source !== prevSource)) {
      const base = {
        source,
        oblast: cfg.oblast,
        ...(cfg.regionId ? { regionId: cfg.regionId } : {}),
      };
      if (prevLevel === 'none') {
        e.since = source === 'api' ? sinceOf(e.apiStart, t) : t;
        e.clearedAt = null;
        record(id, 'alert_start', { ...base, level }, source === 'test' ? who : SYSTEM);
      } else if (level === 'none') {
        const durationSec = e.since === null ? undefined : Math.round((t - e.since) / 1000);
        record(
          id,
          'alert_end',
          {
            ...base,
            source: prevSource,
            level,
            from: prevLevel,
            ...(durationSec !== undefined ? { durationSec } : {}),
            ...(reason ? { reason } : {}),
          },
          prevSource === 'test' ? who : SYSTEM,
        );
        e.since = null;
        // An alert dropped for lack of confirmation was never refuted: no «ВІДБІЙ» screen for it.
        e.clearedAt = reason === 'stale' ? null : t;
      } else {
        if (source !== prevSource) e.since = source === 'api' ? sinceOf(e.apiStart, t) : t;
        record(
          id,
          'alert_change',
          { ...base, level, from: prevLevel, ...(reason ? { reason } : {}) },
          source === 'test' ? who : SYSTEM,
        );
      }
      e.level = level;
    }
    e.source = e.level === 'none' ? 'api' : source;

    const block = blockOf(e);
    const own = JSON.stringify({ ...block, map: null });
    const full = JSON.stringify(block);
    const announce = () => {
      e.json = full;
      e.touchedAt = t;
      if (!silent) o.changes.touch(id);
    };
    if (own !== e.ownJson) {
      e.ownJson = own;
      announce();
    } else if (full !== e.json && t - e.touchedAt >= MAP_TOUCH_MIN_MS) {
      // Only the map changed (some other oblast): one announcement per minute per organization
      // (the next cycle announces a change that came too early).
      announce();
    }
  }

  const evaluateAll = () => {
    for (const [id, e] of entries) {
      // One organization's failure must not stop the others.
      try {
        evaluate(id, e);
      } catch (err) {
        log.warn({ err: (err as Error).name }, 'alerts: could not evaluate an organization');
      }
    }
  };

  /** Sets `anyActive`; when it turns on while the loop sleeps in idle mode, poll right away. */
  function activated(now_: boolean): void {
    const was = anyActive;
    anyActive = now_;
    if (now_ && !was && loop && currentClient()) void runCycle().catch(() => undefined);
  }

  async function loadConfigs(): Promise<void> {
    // Entries created while the query runs (ensure) are not ours to delete.
    const before = new Map([...entries].map(([id, e]) => [id, e.ver]));
    const rows = await listAlertConfigs(o.db, o.onlyOrganizations);
    const live = new Set<string>();
    for (const r of rows) {
      live.add(r.organizationId);
      const config = toAlertSettings(r.alerts);
      const e = entries.get(r.organizationId);
      // A reload (admin save) that ran while the query was in flight is newer than these rows.
      if (e) {
        if (e.ver === before.get(r.organizationId)) e.config = config;
      } else entries.set(r.organizationId, freshEntry(config));
    }
    for (const id of before.keys()) if (!live.has(id)) entries.delete(id);
    anyActive = [...entries.values()].some((e) => e.config.oblast !== null);
    configsLoaded = true;
  }

  /** The entry of one organization, loaded through a tenant-scoped read when it is not known yet. */
  function ensure(id: string): Promise<OrgEntry> {
    const known = entries.get(id);
    if (known) return Promise.resolve(known);
    let p = loading.get(id);
    if (!p) {
      p = (async () => {
        const row = await forOrganization(o.db, id, NOOP_HOOKS).settings.findFirst({
          select: { alerts: true },
        });
        // A parallel loadConfigs/ensure may have created it meanwhile: never overwrite (it could
        // hold a test alert or a running alert, and a second entry would journal a second start).
        const raced = entries.get(id);
        if (raced) return raced;
        const e = freshEntry(toAlertSettings(row?.alerts));
        entries.set(id, e);
        activated([...entries.values()].some((x) => x.config.oblast !== null));
        evaluate(id, e, SYSTEM, true);
        return e;
      })().finally(() => loading.delete(id));
      loading.set(id, p);
    }
    return p;
  }

  // ---- polling ------------------------------------------------------------------------------
  let running: Promise<number> | null = null;

  /**
   * THE evaluation entry (ADR 0015): a normalized snapshot -> derived statuses -> every
   * organization re-evaluated. A poll feeds it today; a webhook handler may feed it later
   * (`'push'`), after its own review. A push is not proof that polling works, so it touches no
   * failure counters.
   */
  function ingest(snap: AlertSnapshot, source: 'poll' | 'push'): void {
    const derived = derive(snap, undefined, { promoteOblast: o.promoteOblast ?? true });
    snapshot = { derived, map: derived.mapString(), at: now() };
    if (source === 'poll') {
      lastAnswerPartial = (snap.skipped ?? 0) > 0;
      lastSuccessAt = now();
      pollSeq++;
      // The answer is fresher than anything stored: the stored state has done its job.
      restored = null;
    }
    if (snap.skipped) {
      log.warn({ skipped: snap.skipped }, 'alerts: malformed entries of the answer were skipped');
    }
    for (const id of derived.unknownRegions) {
      if (loggedUnknown.size < 50 && !loggedUnknown.has(id)) {
        loggedUnknown.add(id);
        // Ids are the provider's public numbers: not secret, useful to refresh the region list.
        log.warn({ regionId: id }, 'alerts: region id not in the shipped region list');
      }
    }
    log.debug(
      {
        source,
        entries: snap.entries,
        air: derived.airAlerts,
        unknown: derived.unknownRegions.length,
        ignored: Object.values(derived.ignoredTypes).reduce((a, b) => a + b, 0),
      },
      'alerts snapshot ingested',
    );
    evaluateAll();
    observeWatched();
    armExpiry();
  }

  /**
   * Hands the keeper the statuses of every region some clinic watches (its oblast and its selected
   * district or community), as this answer says. The keeper decides what is written and when.
   */
  function observeWatched(): void {
    // Nothing is watched before the clinics are known: an empty list would erase every stored row.
    if (!keeper || !snapshot || !configsLoaded || entries.size === 0) return;
    const { derived } = snapshot;
    keeper.observe(
      watchedRegionIds([...entries.values()].map((e) => e.config)).map((regionId) => ({
        regionId,
        status: derived.statusOf(regionId),
        startedAt: derived.startOf(regionId),
      })),
      { partial: lastAnswerPartial },
    );
  }

  /**
   * Reads the stored state at start (BEFORE the first poll) and arms the end of the trust window.
   * Without a provider key nothing could ever confirm or refute it, so nothing is restored.
   * Returns the stored alerts that are too old to show, for the journal.
   */
  async function restoreState(): Promise<ReadonlyMap<string, RestoredRegion>> {
    const none = new Map<string, RestoredRegion>();
    if (!keeper || !currentClient()) return none;
    const { fresh, stale } = await keeper.restore();
    if (fresh.length > 0) {
      restored = new Map(fresh.map((r) => [r.regionId, r]));
      restoredUntil = now() + restoreTrustMs;
      clearTimeout(restoreTimer);
      // The poll loop may be slow or stopped (a long Retry-After): the window must end on time anyway.
      restoreTimer = setTimeout(() => {
        // Closed for good, by this timer and not by the system clock (it may have jumped back); a
        // clinic loaded from now on gets nothing from the stored state.
        restored = null;
        restoredUntil = -Infinity;
        evaluateAll();
        logStatusChange();
      }, restoreTrustMs + 1);
      restoreTimer.unref?.();
    }
    return new Map(stale.map((r) => [r.regionId, r]));
  }

  /** The journal closes alerts that were on when the server stopped but are too old to show again. */
  function journalStale(stale: ReadonlyMap<string, RestoredRegion>): void {
    if (stale.size === 0) return;
    for (const [id, e] of entries) {
      if (e.level !== 'none') continue;
      const base = baselineOf(e.config, stale);
      if (!base) continue;
      record(
        id,
        'alert_end',
        {
          source: 'api',
          oblast: e.config.oblast,
          ...(base.regionId ? { regionId: base.regionId } : {}),
          level: 'none',
          from: base.level,
          reason: 'stale',
        },
        SYSTEM,
      );
    }
  }

  /** The data must expire on time even when no poll runs then (a long Retry-After, a backoff). */
  function armExpiry(): void {
    clearTimeout(expiryTimer);
    if (!snapshot) return;
    const left = snapshot.at + maxAgeMs() - now();
    if (left < 0) return;
    expiryTimer = setTimeout(() => {
      evaluateAll();
      logStatusChange();
    }, left + 1);
    expiryTimer.unref?.();
  }

  /** Delay before the next poll after a failure (a 429 and a rejected key have their own rules). */
  function failureDelay(error: UpstreamError): number {
    if (error.kind === 'auth') return AUTH_RETRY_MS;
    if (error.kind === 'rate_limit') {
      const wait = Math.max(RATE_LIMIT_MIN_WAIT_MS, (error.retryAfterSec ?? 0) * 1000);
      return Math.min(MAX_WAIT_MS, wait);
    }
    return Math.max(backoffMs(failures, ERROR_BACKOFF_BASE_MS), effectiveIntervalMs());
  }

  async function cycle(): Promise<number> {
    attempted = true;
    try {
      await loadConfigs();
    } catch (err) {
      // The database is down: keep the configs we have, the boards keep what they show.
      log.warn({ err: (err as Error).name }, 'alerts: could not read the organization settings');
    }
    const client = currentClient();
    if (!client || !anyActive) {
      evaluateAll();
      logStatusChange();
      return nextDelay(effectiveIntervalMs());
    }
    // Every request of the service passes the governor (poll, forced poll, later a webhook trigger).
    if (!budget.tryTake()) {
      return nextDelay(Math.max(1000, budget.retryAfterMs()));
    }
    const started = now();
    const r = await bounded(client.alerts());
    if (r.kind === 'ok') {
      failures = 0;
      rateLimited = 0;
      lastPollFailed = false;
      lastFailure = null;
      if (slowMode && ++okInSlowMode >= OK_POLLS_TO_RESTORE) {
        slowMode = false;
        okInSlowMode = 0;
      }
      ingest(r.snapshot, 'poll');
      logStatusChange();
      return nextDelay(effectiveIntervalMs());
    }
    const error = r.error;
    lastPollFailed = true;
    lastFailure = error;
    if (error.kind === 'rate_limit') {
      slowMode = true;
      okInSlowMode = 0;
      rateLimited++;
    } else {
      failures++;
    }
    noteFailure(error);
    log.debug({ ms: now() - started }, 'alerts poll failed');
    evaluateAll();
    armExpiry();
    logStatusChange();
    return nextDelay(failureDelay(error));
  }

  function nextDelay(ms: number): number {
    nextAttemptAt = now() + ms;
    return ms;
  }

  let loop: Loop | null = null;

  /** One polling cycle (tests, and "refresh now"); returns the delay before the next one. */
  function runCycle(): Promise<number> {
    // Never two cycles at once: a second caller gets the running one.
    running ??= cycle().finally(() => {
      running = null;
    });
    return running;
  }
  /** Resolves when the journal rows of the events so far are written. */
  async function idle(): Promise<void> {
    while (journal.size > 0) await Promise.all(journal.values());
    await keeper?.idle();
  }
  /** What `/api/player/state` carries: loads the organization first when needed. */
  async function playerAlert(id: string): Promise<PlayerAlert> {
    try {
      return blockOf(await ensure(id));
    } catch (err) {
      // A failing alert read must never fail the schedule.
      log.warn({ err: (err as Error).name }, 'alerts: could not load the organization alert');
      return { ...NO_ALERT };
    }
  }

  return {
    health,
    ingest,
    runCycle,
    idle,
    playerAlert,

    async start(opts: { loop?: boolean; firstDelayMs?: number } = {}): Promise<void> {
      try {
        // The stored state first: the entries created below start from it.
        const stale = await restoreState();
        await loadConfigs();
        for (const [id, e] of entries) evaluate(id, e, SYSTEM, true);
        journalStale(stale);
      } catch (err) {
        log.warn({ err: (err as Error).name }, 'alerts: could not read the organization settings');
      }
      logStatusChange();
      if ((!dynamicClient && !currentClient()) || opts.loop === false || loop) return;
      loop = createLoop({
        // A short pause after boot, so a restart loop cannot hammer the API.
        firstDelayMs: opts.firstDelayMs ?? 2_000 + Math.floor(Math.random() * 3_000),
        run: runCycle,
        onCrash: (err) => log.error({ err: (err as Error).name }, 'alerts: polling cycle crashed'),
      });
      loop.start();
    },
    loopRunning: () => loop !== null,
    /**
     * The key of the provider was replaced (СА-12): what the old key earned is forgotten (an
     * authorisation failure, a slow mode, the waiting time) and a poll is made now, so the owner
     * sees the result of the new key in seconds, not after the slow retry of the old failure.
     */
    tokenChanged(): void {
      failures = 0;
      rateLimited = 0;
      lastPollFailed = false;
      lastFailure = null;
      lastError = null;
      slowMode = false;
      okInSlowMode = 0;
      nextAttemptAt = null;
      if (loop && currentClient()) void runCycle().catch(() => undefined);
    },
    async stop(): Promise<void> {
      for (const id of [...testTimers.keys()]) clearTestTimer(id);
      await loop?.stop();
      loop = null;
      await running?.catch(() => undefined);
      clearTimeout(expiryTimer);
      clearTimeout(restoreTimer);
      // The last confirmation goes to the database, so the next start sees a fresh state.
      await keeper?.flush({ final: true });
      await idle();
    },

    /** Sync read of the current player block; null when the organization is not loaded. */
    peek(id: string): PlayerAlert | null {
      const e = entries.get(id);
      return e ? blockOf(e) : null;
    },
    /** Status for the admin screen (6.2): service health plus this organization's alert. */
    async statusFor(id: string) {
      const alert = await playerAlert(id);
      const cfg = entries.get(id)?.config;
      if (!cfg || cfg.oblast === null) {
        // Nothing of this organization is polled: say nothing about the service's requests.
        return {
          status: (currentClient() ? 'idle' : 'no_token') as AlertsStatus,
          hasData: false,
          consecutiveErrors: 0,
          lastError: null,
          lastSuccessAt: null,
          nextAttemptAt: null,
          effectiveIntervalSec: null as number | null,
          unknownRegions: 0,
          ignoredTypes: {} as Record<string, number>,
          snapshotAgeSec: null as number | null,
          testActiveUntil: testUntil(id),
          testLevel: entries.get(id)?.test?.level ?? null,
          alert,
        };
      }
      return {
        ...healthBase(),
        testActiveUntil: testUntil(id),
        testLevel: entries.get(id)?.test?.level ?? null,
        alert,
      };
    },

    /** Call after a settings commit (6.2): re-reads the organization, recomputes, tells the boards. */
    async reload(id: string): Promise<void> {
      const row = await forOrganization(o.db, id, NOOP_HOOKS).settings.findFirst({
        select: { alerts: true },
      });
      const e = await ensure(id);
      e.config = toAlertSettings(row?.alerts);
      e.ver++;
      activated([...entries.values()].some((x) => x.config.oblast !== null));
      evaluate(id, e);
    },

    /** Test mode (6.6): `null` ends it. Journaled with the acting user. */
    async setTest(id: string, level: TestLevel | null, who: TestActor): Promise<PlayerAlert> {
      const e = await ensure(id);
      clearTestTimer(id);
      if (level) {
        // The deadline belongs to the chain of tests: a repeat or a level change keeps it, so
        // nobody can keep a test alive by pressing the button again.
        const until = e.test && e.test.until > now() ? e.test.until : now() + testMaxMs;
        e.test = { level, until };
        // Real timer (unref): the loop does not run without a token, and a test must still end.
        const timer = setTimeout(() => expireTest(id, until), Math.max(0, until - now()));
        timer.unref();
        testTimers.set(id, timer);
      } else {
        e.test = null;
      }
      evaluate(id, e, who);
      return blockOf(e);
    },
  };
}
export type AlertsService = ReturnType<typeof createAlertsService>;

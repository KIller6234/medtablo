// Air-raid alert service (task 6.1, ADR 0013). The ONLY poller of alerts.in.ua; boards never call
// it. Responsibilities, each tested in service.test.ts:
//  - one by-oblast request per cycle serves every organization (27 characters = every region);
//    one extra request per DISTINCT hromada uid (shared by organizations), at most
//    MAX_HROMADA_PER_CYCLE per cycle, round robin, behind a hard budget of 8 requests per minute;
//  - cache in memory, If-Modified-Since, 10 s timeout, backoff 30 s -> 5 min, 429 skips 2 cycles;
//  - a state per organization (level, since, source, clearedAt, data flag, map) that the state
//    builder reads; when it changes the organization is told through `changes.touch` AFTER the
//    in-memory state is updated (writers without a request must touch, ADR 0012 amendment 7);
//  - alert start / change / end go to the AuditLog (also for the test mode of 6.6);
//  - a running alert is never dropped because the feed failed (better one alarm too many), except
//    after `holdMaxMs` without any confirmation: then it ends with reason "stale".
import {
  ALERT_TEST_MAX_MS,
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
import { backoffMs, BASE_INTERVAL_MS, createLoop, type Loop } from '../jobs/poller.js';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';
import { createRequestBudget, type RequestBudget } from './budget.js';
import { listAlertConfigs } from './unscoped.js';
import type { AlertsClient, UpstreamError, UpstreamErrorKind, UpstreamResult } from './upstream.js';

export const MAX_HROMADA_PER_CYCLE = 3;
/** Requests kept free for the oblast request: hromadas use at most 6 of the 8 per minute. */
export const HROMADA_BUDGET_RESERVE = 2;
export const HOLD_MAX_MS = 2 * 3_600_000;
export const HROMADA_MAX_AGE_MS = 10 * 60_000;
/** After this many failures in a row the data is "no data" (docs/ALERTS.md). */
export const ERRORS_TO_NO_DATA = 3;
/** A map-only change (another oblast) reaches an organization's boards at most this often. */
export const MAP_TOUCH_MIN_MS = 60_000;
/** The oblast snapshot is data only while younger than this many polling intervals. */
export const OBLAST_MAX_AGE_INTERVALS = 12;
/** Distinct hromada uids polled by the whole process (the request budget is shared, 6.2). */
/** No upstream call may block a polling cycle longer than this, whatever the client does. */
export const REQUEST_DEADLINE_MS = 15_000;
export const MAX_DISTINCT_HROMADAS = 30;
/** A uid that answered "not found" (or any 4xx but 429) is asked again after this long. */
export const HROMADA_NOT_FOUND_RETRY_MS = 3_600_000;

export type AlertsStatus = 'starting' | 'no_token' | 'idle' | 'ok' | 'degraded' | 'no_data';

export interface AlertsHealth {
  status: AlertsStatus;
  /** true while the oblast data is fresh enough to show on the map. */
  hasData: boolean;
  consecutiveErrors: number;
  /** Last failure (kept after recovery, with its time); never contains upstream text or the token. */
  lastError: {
    kind: UpstreamErrorKind;
    httpStatus?: number;
    retryAfterSec?: number;
    scope: 'oblasts' | 'hromada';
    at: string;
  } | null;
  lastSuccessAt: string | null;
  nextAttemptAt: string | null;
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
  /** null = no token (ALERTS_TOKEN unset): nothing is requested, status `no_token`. */
  client: AlertsClient | null;
  changes: { touch(organizationId: string): void };
  audit: Pick<AuditWriter, 'write'>;
  now?: () => number;
  log?: Logger;
  budget?: RequestBudget;
  intervalMs?: number;
  holdMaxMs?: number;
  hromadaMaxAgeMs?: number;
  /** Test seam: how long a test alert lasts (default ALERT_TEST_MAX_MS). */
  testMaxMs?: number;
  /** Test seam: the cycle-level cap on one upstream call (default REQUEST_DEADLINE_MS). */
  requestDeadlineMs?: number;
  /** Test seam: only these organizations (a shared test database holds many others). */
  onlyOrganizations?: string[];
}

interface Snapshot<T> {
  value: T;
  at: number;
  lastModified: string | null;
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
  /** Region the apiLevel was computed for: a held level does not survive a region change. */
  apiKey: string;
  /** The real (API) level as last journaled or shown: lets a change hidden by a test be recorded. */
  apiSeen: AlertLevel;
  json: string;
  /** Block without the map: a change in it is announced at once. */
  ownJson: string;
  /** Bumped by every settings change (reload); loadConfigs must not overwrite a newer config. */
  ver: number;
  touchedAt: number;
}

const DEFINITIVE: ReadonlySet<UpstreamErrorKind> = new Set(['unauthorized', 'forbidden']);
const SYSTEM = { actor: 'system' } as const;

export function createAlertsService(o: AlertsServiceOptions) {
  const now = o.now ?? Date.now;
  const log: Logger = o.log ?? { info() {}, warn() {}, error() {}, debug() {} };
  const intervalMs = o.intervalMs ?? BASE_INTERVAL_MS;
  const holdMaxMs = o.holdMaxMs ?? HOLD_MAX_MS;
  const hromadaMaxAgeMs = o.hromadaMaxAgeMs ?? HROMADA_MAX_AGE_MS;
  const budget = o.budget ?? createRequestBudget({ now });
  const client = o.client;

  const requestDeadlineMs = o.requestDeadlineMs ?? REQUEST_DEADLINE_MS;
  /** Defence in depth: the client has its own deadline, this one guarantees the cycle returns. */
  async function bounded<T>(p: Promise<UpstreamResult<T>>): Promise<UpstreamResult<T>> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<UpstreamResult<T>>((resolve) => {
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
  let oblasts: Snapshot<string> | null = null;
  const hromadas = new Map<string, Snapshot<AlertStatusChar>>();
  /** When each uid was last asked (oldest first = fair) and when a failed one may be asked again. */
  const hromadaTried = new Map<string, number>();
  const hromadaNotBefore = new Map<string, number>();
  /** Last failure per scope: the oblast request and each hromada uid (statusFor filters by org). */
  let oblastLastError: AlertsHealth['lastError'] = null;
  const hromadaErrors = new Map<string, NonNullable<AlertsHealth['lastError']>>();

  // ---- health -----------------------------------------------------------------------------
  let attempted = false;
  let failures = 0;
  let oblastFailure: UpstreamError | null = null;
  let lastError: AlertsHealth['lastError'] = null;
  let lastSuccessAt: number | null = null;
  let nextAttemptAt: number | null = null;
  let anyActive = false;
  let lastStatus: AlertsStatus | null = null;

  // A snapshot from before a long idle period (nobody had a region) must never look fresh.
  const oblastMaxAgeMs = intervalMs * OBLAST_MAX_AGE_INTERVALS;
  const hasData = () =>
    oblasts !== null &&
    now() - oblasts.at <= oblastMaxAgeMs &&
    failures < ERRORS_TO_NO_DATA &&
    !(oblastFailure && DEFINITIVE.has(oblastFailure.kind));

  function status(): AlertsStatus {
    if (!client) return 'no_token';
    if (!attempted) return 'starting';
    if (!anyActive) return 'idle';
    if (failures === 0) return 'ok';
    return failures >= ERRORS_TO_NO_DATA || (oblastFailure && DEFINITIVE.has(oblastFailure.kind))
      ? 'no_data'
      : 'degraded';
  }

  function testUntil(id: string): string | null {
    const until = entries.get(id)?.test?.until;
    return until === undefined ? null : new Date(until).toISOString();
  }

  /** The newest error that concerns the organization with this hromada uid (or none). */
  function relevantError(uid: string | null): AlertsHealth['lastError'] {
    const h = uid ? (hromadaErrors.get(uid) ?? null) : null;
    if (h && oblastLastError) return h.at > oblastLastError.at ? h : oblastLastError;
    return h ?? oblastLastError;
  }

  function health(uid: string | null | undefined = undefined): AlertsHealth {
    const s = status();
    return {
      status: s,
      hasData: client !== null && (s === 'ok' || s === 'degraded') && hasData(),
      consecutiveErrors: failures,
      lastError: uid === undefined ? lastError : relevantError(uid),
      lastSuccessAt: lastSuccessAt === null ? null : new Date(lastSuccessAt).toISOString(),
      nextAttemptAt: nextAttemptAt === null ? null : new Date(nextAttemptAt).toISOString(),
    };
  }

  function noteFailure(error: UpstreamError, scope: 'oblasts' | 'hromada', uid?: string): void {
    lastError = { ...error, scope, at: new Date(now()).toISOString() };
    if (scope === 'oblasts') oblastLastError = lastError;
    else if (uid) hromadaErrors.set(uid, lastError);
    // Kind and status code only: never the answer's text, never a header.
    log.debug({ kind: error.kind, httpStatus: error.httpStatus, scope }, 'alerts request failed');
  }

  function logStatusChange(): void {
    const s = status();
    if (s === lastStatus) return;
    const prev = lastStatus;
    lastStatus = s;
    const level = s === 'ok' || s === 'idle' || s === 'starting' ? 'info' : 'warn';
    log[level](
      { from: prev, to: s, kind: lastError?.kind, httpStatus: lastError?.httpStatus, failures },
      'alerts.in.ua status changed',
    );
  }

  // ---- per-organization state ---------------------------------------------------------------
  const blockOf = (e: OrgEntry): PlayerAlert => ({
    level: e.level,
    since: e.since === null ? null : new Date(e.since).toISOString(),
    source: e.source,
    data: e.data,
    oblast: e.config.oblast,
    map: e.data ? e.map : null,
    clearedAt: e.clearedAt === null ? null : new Date(e.clearedAt).toISOString(),
    siren: e.config.siren,
    showMap: e.config.showMap,
  });

  const pending = new Set<Promise<unknown>>();
  const track = (p: Promise<unknown>) => {
    pending.add(p);
    void p.finally(() => pending.delete(p));
  };

  function record(
    id: string,
    action: 'alert_start' | 'alert_change' | 'alert_end',
    details: Record<string, unknown>,
    who: TestActor,
  ): void {
    // The writer never throws (a journal failure must not stop an alert).
    track(
      o.audit.write({
        organizationId: id,
        actor: who.actor,
        ...(who.userId ? { userId: who.userId } : {}),
        ...(who.ip ? { ip: who.ip } : {}),
        action,
        entity: 'alert',
        details,
      }),
    );
  }

  function freshEntry(config: AlertSettings): OrgEntry {
    return {
      config,
      test: null,
      level: 'none',
      source: 'api',
      since: null,
      clearedAt: null,
      data: false,
      map: null,
      apiLevel: 'none',
      apiKey: '',
      apiSeen: 'none',
      json: '',
      ownJson: '',
      ver: 0,
      touchedAt: 0,
    };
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
    const key = `${cfg.oblast}|${cfg.hromadaUid ?? ''}|${cfg.partialAsYellow}`;
    if (cfg.oblast === null) {
      e.apiLevel = 'none';
      e.apiKey = key;
      e.data = false;
      e.map = null;
    } else if (hasData() && oblasts) {
      const uid = cfg.hromadaUid;
      const h = uid ? hromadas.get(uid) : undefined;
      e.apiLevel = computeLevel({
        oblast: oblasts.value[cfg.oblast] as AlertStatusChar,
        hromadaUid: uid,
        hromada: h && t - h.at <= hromadaMaxAgeMs ? h.value : null,
        partialAsYellow: cfg.partialAsYellow,
      });
      e.apiKey = key;
      e.data = true;
      e.map = oblasts.value;
    } else {
      e.data = false;
      e.map = null;
      // Hold a running alert through failures (never drop on silence), but only for the same
      // region settings and only for a bounded time.
      const holdable =
        e.apiLevel !== 'none' &&
        e.apiKey === key &&
        lastSuccessAt !== null &&
        t - lastSuccessAt <= holdMaxMs;
      if (e.apiLevel !== 'none' && !holdable && e.apiKey === key) reason = 'stale';
      if (!holdable) e.apiLevel = 'none';
      e.apiKey = key;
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
          ...(cfg.hromadaUid ? { hromadaUid: cfg.hromadaUid } : {}),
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
        ...(cfg.hromadaUid ? { hromadaUid: cfg.hromadaUid } : {}),
      };
      if (prevLevel === 'none') {
        e.since = t;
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
        e.clearedAt = t;
      } else {
        if (source !== prevSource) e.since = t;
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
    if (now_ && !was && loop && client) void runCycle().catch(() => undefined);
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
        activated(e.config.oblast !== null);
        evaluate(id, e, SYSTEM, true);
        return e;
      })().finally(() => loading.delete(id));
      loading.set(id, p);
    }
    return p;
  }

  // ---- polling ------------------------------------------------------------------------------
  function wantedHromadas(): string[] {
    const set = new Set<string>();
    for (const e of entries.values()) {
      if (e.config.oblast !== null && e.config.hromadaUid) set.add(e.config.hromadaUid);
    }
    // The cap is enforced when settings are written; a configured uid is never silently ignored here
    // (if more than the cap exist anyway, they are served by staleness, see pollHromadas).
    return [...set].sort();
  }

  function cycleDelay(error: UpstreamError | null, extraMs: number): number {
    if (!error) return Math.max(intervalMs, extraMs);
    let d = backoffMs(failures, intervalMs);
    if (error.kind === 'rate_limited') {
      // Skip two cycles at least, and whatever Retry-After asks for.
      d = Math.max(d, 3 * intervalMs, (error.retryAfterSec ?? 0) * 1000);
    }
    return Math.max(d, extraMs);
  }

  let running: Promise<number> | null = null;

  async function cycle(): Promise<number> {
    attempted = true;
    try {
      await loadConfigs();
    } catch (err) {
      // The database is down: keep the configs we have, the boards keep what they show.
      log.warn({ err: (err as Error).name }, 'alerts: could not read the organization settings');
    }
    if (!client) {
      evaluateAll();
      logStatusChange();
      return nextDelay(intervalMs);
    }
    if (!anyActive) {
      evaluateAll();
      logStatusChange();
      return nextDelay(intervalMs);
    }
    if (!budget.tryTake()) {
      return nextDelay(Math.max(1000, budget.retryAfterMs()));
    }
    const r = await bounded(client.oblasts(oblasts?.lastModified));
    let oblastError: UpstreamError | null = null;
    if (r.kind === 'ok') {
      oblasts = { value: r.value, at: now(), lastModified: r.lastModified };
    } else if (r.kind === 'not_modified' && oblasts) {
      oblasts = { ...oblasts, at: now() };
    } else {
      oblastError = r.kind === 'error' ? r.error : { kind: 'bad_response' };
    }
    let extra = 0;
    if (oblastError) {
      failures++;
      oblastFailure = oblastError;
      noteFailure(oblastError, 'oblasts');
    } else {
      failures = 0;
      oblastFailure = null;
      lastSuccessAt = now();
      // Hromadas only when the oblast answer is good (a failing upstream is not hammered).
      extra = await pollHromadas();
    }
    evaluateAll();
    logStatusChange();
    return nextDelay(cycleDelay(oblastError, extra));
  }

  async function pollHromadas(): Promise<number> {
    const uids = wantedHromadas();
    if (uids.length === 0 || !client) return 0;
    let extra = 0;
    // Oldest attempt first (never asked = first), uids waiting after a "not found" are skipped.
    const t0 = now();
    const due = uids
      .filter((u) => (hromadaNotBefore.get(u) ?? 0) <= t0)
      .sort((x, y) => (hromadaTried.get(x) ?? 0) - (hromadaTried.get(y) ?? 0) || (x < y ? -1 : 1));
    const take = Math.min(MAX_HROMADA_PER_CYCLE, due.length);
    for (let i = 0; i < take; i++) {
      if (!budget.tryTake({ reserve: HROMADA_BUDGET_RESERVE })) break;
      const uid = due[i]!;
      hromadaTried.set(uid, now());
      const prev = hromadas.get(uid);
      const r = await bounded(client.region(uid, prev?.lastModified));
      if (r.kind === 'ok') {
        hromadas.set(uid, { value: r.value, at: now(), lastModified: r.lastModified });
        hromadaErrors.delete(uid);
      } else if (r.kind === 'not_modified' && prev) {
        hromadas.set(uid, { ...prev, at: now() });
        hromadaErrors.delete(uid);
      } else {
        const error = r.kind === 'error' ? r.error : ({ kind: 'bad_response' } as UpstreamError);
        noteFailure(error, 'hromada', uid);
        const code = error.httpStatus ?? 0;
        if (error.kind === 'http_error' && code >= 400 && code < 500) {
          // Unknown uid: asked at most once an hour, and its old answer is dropped so the
          // oblast decides (never a stale override, never a false red).
          hromadaNotBefore.set(uid, now() + HROMADA_NOT_FOUND_RETRY_MS);
          hromadas.delete(uid);
        }
        if (error.kind === 'rate_limited') {
          extra = Math.max(extra, 3 * intervalMs, (error.retryAfterSec ?? 0) * 1000);
          break;
        }
      }
    }
    // Forget uids nobody uses any more.
    for (const m of [hromadas, hromadaTried, hromadaNotBefore, hromadaErrors]) {
      for (const uid of [...m.keys()]) if (!uids.includes(uid)) m.delete(uid);
    }
    return extra;
  }

  function nextDelay(ms: number): number {
    nextAttemptAt = now() + ms;
    return ms;
  }

  // ---- public API -----------------------------------------------------------------------------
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
    while (pending.size > 0) await Promise.allSettled([...pending]);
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
    runCycle,
    idle,
    playerAlert,

    async start(opts: { loop?: boolean; firstDelayMs?: number } = {}): Promise<void> {
      try {
        await loadConfigs();
        for (const [id, e] of entries) evaluate(id, e, SYSTEM, true);
      } catch (err) {
        log.warn({ err: (err as Error).name }, 'alerts: could not read the organization settings');
      }
      logStatusChange();
      if (!client || opts.loop === false || loop) return;
      loop = createLoop({
        // A short pause after boot, so a restart loop cannot hammer the API.
        firstDelayMs: opts.firstDelayMs ?? 2_000 + Math.floor(Math.random() * 3_000),
        run: runCycle,
        onCrash: (err) => log.error({ err: (err as Error).name }, 'alerts: polling cycle crashed'),
      });
      loop.start();
    },
    loopRunning: () => loop !== null,
    async stop(): Promise<void> {
      for (const id of [...testTimers.keys()]) clearTestTimer(id);
      await loop?.stop();
      loop = null;
      await running?.catch(() => undefined);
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
      // Only errors of this organization's own requests: the oblast one and its own hromada uid.
      const cfg = entries.get(id)?.config;
      if (!cfg || cfg.oblast === null) {
        // Nothing of this organization is polled: say nothing about the others' requests.
        return {
          status: (client ? 'idle' : 'no_token') as AlertsStatus,
          hasData: false,
          consecutiveErrors: 0,
          lastError: null,
          lastSuccessAt: null,
          nextAttemptAt: null,
          hromadaFresh: null as boolean | null,
          testActiveUntil: testUntil(id),
          testLevel: entries.get(id)?.test?.level ?? null,
          alert,
        };
      }
      const uid = cfg.hromadaUid;
      const h = uid ? hromadas.get(uid) : undefined;
      // false: the uid is configured but there is no trusted answer (not asked yet, stale, unknown):
      // the oblast decides, and the admin is told.
      const hromadaFresh: boolean | null = uid
        ? Boolean(h && now() - h.at <= hromadaMaxAgeMs)
        : null;
      return {
        ...health(uid),
        hromadaFresh,
        testActiveUntil: testUntil(id),
        testLevel: entries.get(id)?.test?.level ?? null,
        alert,
      };
    },

    /**
     * May this organization poll `uid`? false when it would be the 31st distinct uid of the
     * process (the request budget is shared). Reads the freshly stored configs of everyone.
     */
    async canUseHromada(id: string, uid: string): Promise<boolean> {
      const rows = await listAlertConfigs(o.db, o.onlyOrganizations);
      const others = new Set<string>();
      for (const r of rows) {
        const c = toAlertSettings(r.alerts);
        if (r.organizationId !== id && c.oblast !== null && c.hromadaUid) others.add(c.hromadaUid);
      }
      return others.has(uid) || others.size < MAX_DISTINCT_HROMADAS;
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

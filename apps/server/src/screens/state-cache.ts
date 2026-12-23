// Player state cache (ADR 0012 decision 6). SECURITY-CRITICAL: a hit must never serve the body of
// another organization or floor.
//
// - Key: (organizationId, floorId | null). Both come from the screen row the request was just
//   authenticated against (never from the request), and the body is a pure function of them.
// - Value: the serialized state WITHOUT `serverTime`, built once per organization version.
//   The rule: nothing time-dependent and nothing per screen may be inside it (alert state of 6.x
//   is a separate part, appended per request or tied to `versions.bump`).
// - Validity: an entry is used only while the organization version equals the version read
//   BEFORE its build started. A write bumps the version before the commit AND after it
//   (realtime/changes.ts), so a body built in between is dropped.
// - One in-flight build per key; concurrent requests share it. Errors are never cached.
//   During a long write (an import: many version bumps) a request may also join a build that
//   started within JOIN_WINDOW_MS under an OLDER version AND after the organization's last settle
//   (a build that began before the commit may hold pre-write rows, and nothing would notify the
//   boards again). The result is NEVER stored; the settle bump + publish make boards refetch.
// - TTL counts from the build and is NOT refreshed by a hit (a hot key is rebuilt every 10 min at
//   the latest). Memory is bounded by entries (500) and by bytes (64 MB).
// - A 304 is paired with `Cache-Control: no-store` (set by the screens scope): the ETag is only a
//   validator, no cache may reuse the answer without asking us.
import { createHash } from 'node:crypto';
import { gzip } from 'node:zlib';
import type { Versions } from '../realtime/versions.js';

export const STATE_CACHE_MAX = 500;
export const STATE_CACHE_MAX_BYTES = 64 * 1024 * 1024;
export const STATE_CACHE_TTL_MS = 10 * 60_000;
/** A build that started this recently may be joined even under an older version (not stored). */
export const JOIN_WINDOW_MS = 300;
/** A state this big (gzip) strains weak boxes and the 30 s polling: warn, do not refuse. */
export const STATE_GZIP_WARN_BYTES = 40 * 1024;
/** One size warning per (organization, floor) per hour: a hot key must not flood the log. */
export const LARGE_WARN_INTERVAL_MS = 60 * 60_000;

export interface CachedState {
  /** UTF-8 of the serialized state minus the opening brace and `serverTime`: `"organization":...}`. */
  rest: Buffer;
  /** Validator of the content: weak ETag of the hash of `rest` (no version, no time). */
  etag: string;
}

export interface StateCacheOptions {
  versions: Versions;
  max?: number;
  maxBytes?: number;
  ttlMs?: number;
  now?: () => number;
  joinWindowMs?: number;
  /**
   * When the organization's last write settled, on the clock of `now`. A build that started at or
   * before that moment may have read pre-commit rows: it is never joined across a version change.
   */
  settledAt?: (organizationId: string) => number;
  gzipWarnBytes?: number;
  /** Called (off the request path) when a built body is over the gzip limit, at most hourly per key. */
  onLarge?: (gzipBytes: number, organizationId: string) => void;
}

const keyOf = (organizationId: string, floorId: string | null) =>
  // NUL cannot occur in a cuid; `F` / `A` keep "all floors" apart from any real floor id.
  `${organizationId}\u0000${floorId === null ? 'A' : `F${floorId}`}`;

interface Entry extends CachedState {
  version: number;
  at: number;
  org: string;
}

export function createStateCache(o: StateCacheOptions) {
  const max = o.max ?? STATE_CACHE_MAX;
  const maxBytes = o.maxBytes ?? STATE_CACHE_MAX_BYTES;
  const ttlMs = o.ttlMs ?? STATE_CACHE_TTL_MS;
  const now = o.now ?? Date.now;
  const joinMs = o.joinWindowMs ?? JOIN_WINDOW_MS;
  const warnAt = o.gzipWarnBytes ?? STATE_GZIP_WARN_BYTES;
  const entries = new Map<string, Entry>();
  let bytes = 0;
  const inflight = new Map<
    string,
    { version: number; startedAt: number; promise: Promise<CachedState> }
  >();
  const lastWarn = new Map<string, number>();
  const stats = { hits: 0, misses: 0, shared: 0, builds: 0 };

  const drop = (key: string) => {
    const e = entries.get(key);
    if (!e) return;
    entries.delete(key);
    bytes -= e.rest.byteLength;
  };

  /** Size check off the request path (async gzip, never blocks the loop), rate limited per key. */
  function checkSize(key: string, organizationId: string, rest: Buffer): void {
    if (!o.onLarge || rest.byteLength < warnAt) return; // gzip is never bigger than ~the input
    const t = now();
    const prev = lastWarn.get(key);
    if (prev !== undefined && t - prev < LARGE_WARN_INTERVAL_MS) return;
    lastWarn.set(key, t);
    if (lastWarn.size > 2 * max) lastWarn.delete(lastWarn.keys().next().value!);
    gzip(rest, (err, out) => {
      if (!err && out.byteLength > warnAt) o.onLarge?.(out.byteLength, organizationId);
    });
  }

  async function build(
    key: string,
    organizationId: string,
    version: number,
    produce: () => Promise<unknown>,
  ): Promise<CachedState> {
    stats.builds++;
    const json = JSON.stringify(await produce());
    const rest = Buffer.from(json.slice(1), 'utf8'); // the leading `{`: serverTime is spliced in
    const etag = `W/"${createHash('sha256').update(rest).digest('hex').slice(0, 16)}"`;
    const value = { rest, etag };
    // Only a body built under the CURRENT version may be kept.
    if (o.versions.get(organizationId) === version) {
      drop(key);
      entries.set(key, { ...value, version, at: now(), org: organizationId });
      bytes += rest.byteLength;
      // Entries of this organization under an older version can never be served again.
      for (const [k, e] of entries) {
        if (e.org === organizationId && e.version < version) drop(k);
      }
      while ((entries.size > max || bytes > maxBytes) && entries.size > 1) {
        drop(entries.keys().next().value!);
      }
      checkSize(key, organizationId, rest);
    }
    return value;
  }

  return {
    /**
     * `produce` returns the state without `serverTime`. It is called at most once per
     * (organization, floor, version), however many requests ask at the same time.
     */
    async get(
      organizationId: string,
      /** What the body depends on besides the organization: a floor id, `null` (all floors) or an education scope. */
      floorId: string | null,
      produce: () => Promise<unknown>,
    ): Promise<CachedState> {
      const key = keyOf(organizationId, floorId);
      const version = o.versions.get(organizationId); // BEFORE any query of the build
      const t = now();
      const hit = entries.get(key);
      if (hit && hit.version === version && t - hit.at <= ttlMs) {
        entries.delete(key);
        entries.set(key, hit); // LRU: most recently used last (`at` is NOT refreshed)
        stats.hits++;
        return hit;
      }
      if (hit) drop(key);
      const running = inflight.get(key);
      const joinable =
        running !== undefined &&
        (running.version === version ||
          // Older version: only a build that started AFTER the last settle (strictly: a tie in
          // the same millisecond is not trusted) and only within the window.
          (t - running.startedAt <= joinMs &&
            running.startedAt > (o.settledAt?.(organizationId) ?? -Infinity)));
      if (running && joinable) {
        stats.shared++;
        return running.promise;
      }
      stats.misses++;
      const promise = build(key, organizationId, version, produce);
      const mine = { version, startedAt: t, promise };
      inflight.set(key, mine);
      const done = () => {
        if (inflight.get(key) === mine) inflight.delete(key);
      };
      promise.then(done, done);
      return promise;
    },
    size: () => entries.size,
    bytes: () => bytes,
    stats: () => ({ ...stats }),
    clear(): void {
      entries.clear();
      bytes = 0;
    },
  };
}
export type StateCache = ReturnType<typeof createStateCache>;

/** Weak comparison of `If-None-Match` (a list, `*`, with or without `W/`) with our ETag. */
export function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === '*') return true;
  const bare = (t: string) => t.trim().replace(/^W\//, '');
  const mine = bare(etag);
  return header.split(',').some((t) => bare(t) === mine);
}

const CLOSE_BRACE = 0x7d;
/** `{"serverTime":"<iso>",` + the cached rest: a byte splice, no re-serialisation. */
export function spliceState(serverTimeIso: string, rest: Buffer): Buffer {
  // A state is never empty, but `{}` must not produce `{"serverTime":"..",}` (invalid JSON).
  const sep = rest.byteLength === 1 && rest[0] === CLOSE_BRACE ? '' : ',';
  return Buffer.concat([Buffer.from(`{"serverTime":${JSON.stringify(serverTimeIso)}${sep}`), rest]);
}

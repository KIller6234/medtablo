import { playerStateSchema, type PlayerState } from '@medtablo/shared';

/** How long a saved state may be shown without a network (ADR 0012 section 5). */
export const CACHE_TTL_MS = 24 * 3_600_000;
const DB_NAME = 'medtablo-player';
const STORE = 'kv';
const KEY = 'lastState';
const RECORD_VERSION = 1;
/** An IndexedDB call that never answers (blocked upgrade, WebView quirk) must not stall the board. */
const OP_TIMEOUT_MS = 5_000;

export interface CachedState {
  state: PlayerState;
  /** ETag of the held state; informational. */
  etag: string | null;
  /** Device time of the last SUCCESSFUL network read (200 or 304): the "Офлайн з HH:MM" time. */
  savedAt: number;
  /** Set only while an alert is held unconfirmed: when it was last confirmed (`alert-hold.ts`). */
  alertAt?: number;
  /** `serverTime - deviceTime` at the last network answer: a cold start offline keeps the right day and hours. */
  offsetMs?: number;
}

/** The last good state of this screen. Every method resolves; none throws (ADR 0012 section 5). */
export interface StateCache {
  load(tag: string): Promise<CachedState | null>;
  save(tag: string, rec: CachedState): Promise<void>;
  clear(): Promise<void>;
}

/**
 * A non-secret fingerprint of the screen token (the token itself is never stored): a state saved
 * for one pairing is never shown to another. Plain FNV-1a, synchronous, so it also works where
 * `crypto.subtle` does not (a board opened over plain http on a hospital LAN).
 */
export function tokenTag(token: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < token.length; i++) {
    const c = token.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x85ebca6b) >>> 0;
    b = (b ^ (b >>> 13)) >>> 0;
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

interface Deps {
  idb?: IDBFactory | undefined;
  now?: () => number;
}

const defaultIdb = (): IDBFactory | undefined => {
  try {
    return globalThis.indexedDB ?? undefined;
  } catch {
    return undefined;
  }
};

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e instanceof Error ? e : new Error('indexeddb'));
      },
    );
  });
}

export function createStateCache(deps: Deps = {}): StateCache {
  // An explicit `idb: undefined` means "none" (tests, a browser without IndexedDB).
  const idb = 'idb' in deps ? deps.idb : defaultIdb();
  const now = deps.now ?? Date.now;
  let db: IDBDatabase | null = null;
  // Operations run one after another, so a `clear()` queued after a `save()` always wins.
  let chain: Promise<unknown> = Promise.resolve();

  function open(): Promise<IDBDatabase> {
    if (db) return Promise.resolve(db);
    return withTimeout(
      new Promise<IDBDatabase>((resolve, reject) => {
        if (!idb) return reject(new Error('no indexeddb'));
        const req = idb.open(DB_NAME, 1);
        let late = false;
        const lateTimer = setTimeout(() => (late = true), OP_TIMEOUT_MS);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE);
        req.onerror = () => {
          clearTimeout(lateTimer);
          reject(req.error ?? new Error('open'));
        };
        req.onblocked = () => reject(new Error('blocked'));
        req.onsuccess = () => {
          clearTimeout(lateTimer);
          const opened = req.result;
          if (late) return opened.close();
          opened.onversionchange = () => {
            opened.close();
            db = null;
          };
          opened.onclose = () => {
            db = null;
          };
          db = opened;
          resolve(opened);
        };
      }),
      OP_TIMEOUT_MS,
    );
  }

  /** One transaction; `fn` gets the store and returns the request whose result is wanted. */
  async function tx<T>(
    mode: IDBTransactionMode,
    fn: (s: IDBObjectStore) => IDBRequest<T> | null,
  ): Promise<T | undefined> {
    const d = await open();
    return withTimeout(
      new Promise<T | undefined>((resolve, reject) => {
        const t = d.transaction(STORE, mode);
        const req = fn(t.objectStore(STORE));
        t.oncomplete = () => resolve(req?.result);
        t.onerror = () => reject(t.error ?? new Error('tx'));
        t.onabort = () => reject(t.error ?? new Error('abort'));
      }),
      OP_TIMEOUT_MS,
    );
  }

  function queue<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
    const run = chain.then(fn, fn).catch(() => {
      // A broken connection is not kept: close it (a leaked one blocks a later upgrade), reopen next time.
      try {
        db?.close();
      } catch {
        /* already closed */
      }
      db = null;
      return fallback;
    });
    chain = run;
    return run;
  }

  const remove = () => tx('readwrite', (s) => s.delete(KEY));

  return {
    load: (tag) =>
      queue<CachedState | null>(async () => {
        const raw = await tx<unknown>('readonly', (s) => s.get(KEY));
        if (raw === undefined) return null;
        const rec = parse(raw);
        const age = rec ? now() - rec.savedAt : 0;
        // `savedAt` more than 24 h ahead is not a boot-time clock error but garbage: the time would be a lie.
        if (!rec || rec.tokenTag !== tag || Math.abs(age) > CACHE_TTL_MS) {
          await remove();
          return null;
        }
        const { state, etag, savedAt, alertAt, offsetMs } = rec;
        return {
          state,
          etag,
          savedAt,
          ...(alertAt === undefined ? {} : { alertAt }),
          ...(offsetMs === undefined ? {} : { offsetMs }),
        };
      }, null),
    save: (tag, rec) =>
      queue<void>(async () => {
        await tx('readwrite', (s) =>
          s.put(
            {
              v: RECORD_VERSION,
              savedAt: rec.savedAt,
              etag: rec.etag,
              alertAt: rec.alertAt,
              offsetMs: rec.offsetMs,
              tokenTag: tag,
              state: rec.state,
            },
            KEY,
          ),
        );
      }, undefined),
    clear: () => queue<void>(async () => void (await remove()), undefined),
  };

  function parse(raw: unknown): (CachedState & { tokenTag: string }) | null {
    if (typeof raw !== 'object' || raw === null) return null;
    const r = raw as Record<string, unknown>;
    if (r.v !== RECORD_VERSION || typeof r.tokenTag !== 'string') return null;
    if (typeof r.savedAt !== 'number' || !Number.isFinite(r.savedAt)) return null;
    if (r.etag !== null && typeof r.etag !== 'string') return null;
    const state = playerStateSchema.safeParse(r.state);
    if (!state.success) return null;
    // `savedAt` far in the future: a wrong clock at boot, the age is unknown, keep the cache.
    return {
      state: state.data,
      etag: r.etag as string | null,
      savedAt: r.savedAt,
      ...(typeof r.alertAt === 'number' && Number.isFinite(r.alertAt)
        ? { alertAt: r.alertAt }
        : {}),
      ...(typeof r.offsetMs === 'number' && Number.isFinite(r.offsetMs)
        ? { offsetMs: r.offsetMs }
        : {}),
      tokenTag: r.tokenTag,
    };
  }
}

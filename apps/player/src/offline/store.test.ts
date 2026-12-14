import 'fake-indexeddb/auto';
import type { PlayerState } from '@medtablo/shared';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CACHE_TTL_MS, createStateCache, tokenTag } from './store.js';

const HOUR = 3_600_000;
const T0 = Date.parse('2026-01-05T10:00:00Z');
const STATE: PlayerState = {
  serverTime: '2026-01-05T10:00:00.000Z',
  organization: { name: 'Клініка', subtitle: '', logoUrl: null },
  floor: { number: 1, name: '' },
  look: { theme: 'blue', largeText: false },
  doctors: [],
  languages: [],
  langRotation: { langs: ['uk'], seconds: 15 },
};
const TAG = tokenTag(`st_${'a'.repeat(43)}`);
let idb: IDBFactory;
let clock: number;
const make = (...factory: [IDBFactory | undefined] | []) =>
  createStateCache({ idb: factory.length ? factory[0] : idb, now: () => clock });

beforeEach(() => {
  idb = new IDBFactory();
  clock = T0;
});
afterEach(() => vi.useRealTimers());

describe('tokenTag', () => {
  it('is a stable 16 hex fingerprint that differs per token and hides the token', () => {
    const a = tokenTag(`st_${'a'.repeat(43)}`);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(tokenTag(`st_${'a'.repeat(43)}`)).toBe(a);
    expect(tokenTag(`st_${'b'.repeat(43)}`)).not.toBe(a);
  });
});

describe('save and load', () => {
  it('returns the saved state, its etag and savedAt', async () => {
    const c = make();
    await c.save(TAG, { state: STATE, etag: 'W/"x"', savedAt: T0 });
    expect(await c.load(TAG)).toEqual({ state: STATE, etag: 'W/"x"', savedAt: T0 });
  });

  it('survives a new cache object over the same database (a reboot)', async () => {
    await make().save(TAG, { state: STATE, etag: null, savedAt: T0 });
    clock = T0 + HOUR;
    expect((await make().load(TAG))?.savedAt).toBe(T0);
  });

  it('overwrites: only the last good state is kept', async () => {
    const c = make();
    await c.save(TAG, { state: STATE, etag: 'a', savedAt: T0 });
    const next = { ...STATE, floor: { number: 2, name: '' } };
    await c.save(TAG, { state: next, etag: 'b', savedAt: T0 + 1000 });
    expect(await c.load(TAG)).toMatchObject({ etag: 'b', state: { floor: { number: 2 } } });
  });

  it('loads nothing from an empty database', async () => {
    expect(await make().load(TAG)).toBeNull();
  });
});

describe('TTL', () => {
  it('serves a record up to 24 h old', async () => {
    const c = make();
    await c.save(TAG, { state: STATE, etag: null, savedAt: T0 });
    clock = T0 + CACHE_TTL_MS;
    expect(await c.load(TAG)).not.toBeNull();
  });

  it('drops a record older than 24 h, and deletes it', async () => {
    const c = make();
    await c.save(TAG, { state: STATE, etag: null, savedAt: T0 });
    clock = T0 + CACHE_TTL_MS + 1;
    expect(await c.load(TAG)).toBeNull();
    clock = T0;
    expect(await c.load(TAG)).toBeNull();
  });

  it('keeps a record saved "in the future" (a wrong clock at boot): age unknown', async () => {
    const c = make();
    await c.save(TAG, { state: STATE, etag: null, savedAt: T0 + 2 * HOUR });
    expect((await c.load(TAG))?.savedAt).toBe(T0 + 2 * HOUR);
  });

  it('drops a record saved more than 24 h in the future (it would show a time that never was)', async () => {
    const c = make();
    await c.save(TAG, { state: STATE, etag: null, savedAt: T0 + CACHE_TTL_MS + 1 });
    expect(await c.load(TAG)).toBeNull();
  });
});

describe('isolation', () => {
  it('shows nothing for another token (re-pairing) and deletes the old record', async () => {
    const c = make();
    await c.save(TAG, { state: STATE, etag: null, savedAt: T0 });
    const other = tokenTag(`st_${'b'.repeat(43)}`);
    expect(await c.load(other)).toBeNull();
    expect(await c.load(TAG)).toBeNull();
  });

  it('clear() removes the record', async () => {
    const c = make();
    await c.save(TAG, { state: STATE, etag: null, savedAt: T0 });
    await c.clear();
    expect(await c.load(TAG)).toBeNull();
  });

  it('a save queued before clear() cannot resurrect the record', async () => {
    const c = make();
    const saving = c.save(TAG, { state: STATE, etag: null, savedAt: T0 });
    await c.clear();
    await saving;
    expect(await c.load(TAG)).toBeNull();
  });

  it('never stores the token itself', async () => {
    const token = `st_${'z'.repeat(43)}`;
    await make().save(tokenTag(token), { state: STATE, etag: null, savedAt: T0 });
    const raw = await new Promise<unknown>((resolve, reject) => {
      const open = idb.open('medtablo-player');
      open.onsuccess = () => {
        const get = open.result.transaction('kv').objectStore('kv').get('lastState');
        get.onsuccess = () => resolve(get.result);
        get.onerror = () => reject(get.error);
      };
    });
    expect(JSON.stringify(raw)).not.toContain(token);
  });
});

describe('damaged records', () => {
  async function plant(value: unknown): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const open = idb.open('medtablo-player', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('kv');
      open.onsuccess = () => {
        const tx = open.result.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(value, 'lastState');
        tx.oncomplete = () => {
          open.result.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
    });
  }
  const good = { v: 1, savedAt: T0, etag: null, tokenTag: TAG, state: STATE };

  it.each([
    ['unknown version', { ...good, v: 2 }],
    ['a state that fails the schema', { ...good, state: { serverTime: 5 } }],
    ['a missing savedAt', { ...good, savedAt: undefined }],
    ['a string instead of a record', 'oops'],
  ])('treats %s as no cache', async (_n, value) => {
    await plant(value);
    expect(await make().load(TAG)).toBeNull();
  });

  it('reads a good planted record (sanity for the cases above)', async () => {
    await plant(good);
    expect(await make().load(TAG)).not.toBeNull();
  });
});

describe('failure modes never throw', () => {
  const record = { state: STATE, etag: null, savedAt: T0 };

  it('without IndexedDB', async () => {
    const c = make(undefined);
    await expect(c.save(TAG, record)).resolves.toBeUndefined();
    await expect(c.load(TAG)).resolves.toBeNull();
    await expect(c.clear()).resolves.toBeUndefined();
  });

  it('when open() throws (some WebViews)', async () => {
    const bad = {
      open: () => {
        throw new Error('SecurityError');
      },
    } as unknown as IDBFactory;
    const c = make(bad);
    await expect(c.save(TAG, record)).resolves.toBeUndefined();
    await expect(c.load(TAG)).resolves.toBeNull();
  });

  it('when open() fails (private mode)', async () => {
    const bad = {
      open: () => {
        const req: { onerror?: () => void; error: Error } = { error: new Error('x') };
        queueMicrotask(() => req.onerror?.());
        return req;
      },
    } as unknown as IDBFactory;
    const c = make(bad);
    await expect(c.save(TAG, record)).resolves.toBeUndefined();
    await expect(c.load(TAG)).resolves.toBeNull();
  });

  it('when open() never answers (blocked): gives up after a timeout and the next call still works', async () => {
    vi.useFakeTimers();
    let hang = true;
    const real = idb;
    const flaky = {
      open: (...a: Parameters<IDBFactory['open']>) => (hang ? {} : real.open(...a)),
    } as unknown as IDBFactory;
    const c = make(flaky);
    const first = c.load(TAG);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(first).resolves.toBeNull();
    hang = false;
    vi.useRealTimers();
    await c.save(TAG, record);
    expect(await c.load(TAG)).not.toBeNull();
  });

  it('when a write fails with a quota error', async () => {
    const c = make();
    await c.save(TAG, record);
    const closeSpy = vi.spyOn(IDBDatabase.prototype, 'close');
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    await expect(c.save(TAG, { ...record, etag: 'n' })).resolves.toBeUndefined();
    spy.mockRestore();
    expect((await c.load(TAG))?.etag).toBeNull();
    expect(closeSpy).toHaveBeenCalled(); // a failed call drops the connection, it is closed first
  });
});

describe('clock offset kept with the state (R1.6)', () => {
  it('is saved and loaded with the record', async () => {
    const c = make();
    await c.save(TAG, { state: STATE, etag: null, savedAt: T0, offsetMs: -3 * HOUR });
    expect((await make().load(TAG))?.offsetMs).toBe(-3 * HOUR);
  });
  it('a record without it (an older build) loads without one; garbage is dropped', async () => {
    const c = make();
    await c.save(TAG, { state: STATE, etag: null, savedAt: T0 });
    expect((await make().load(TAG))?.offsetMs).toBeUndefined();
    await c.save(TAG, { state: STATE, etag: null, savedAt: T0, offsetMs: Number.NaN });
    expect((await make().load(TAG))?.offsetMs).toBeUndefined();
  });
});

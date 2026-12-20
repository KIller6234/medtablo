import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createVersions } from '../realtime/versions.js';
import {
  createStateCache,
  etagMatches,
  spliceState,
  STATE_CACHE_MAX,
  STATE_GZIP_WARN_BYTES,
} from './state-cache.js';

const body = (tag: string) => ({ organization: { name: tag }, doctors: [] });
const setup = (o: Partial<Parameters<typeof createStateCache>[0]> = {}) => {
  const versions = createVersions(100);
  return { versions, cache: createStateCache({ versions, ...o }) };
};

describe('state cache', () => {
  it('builds once per (organization, floor, version) and serves hits afterwards', async () => {
    const { cache } = setup();
    const produce = vi.fn(async () => body('a'));
    const first = await cache.get('o1', 'f1', produce);
    const second = await cache.get('o1', 'f1', produce);
    expect(produce).toHaveBeenCalledTimes(1);
    expect(second.rest).toBe(first.rest); // the very same Buffer
    expect(second.etag).toBe(first.etag);
    expect(cache.stats()).toMatchObject({ hits: 1, misses: 1, builds: 1 });
  });

  it('never mixes organizations, floors, or "all floors" with a floor', async () => {
    const { cache } = setup();
    const a = await cache.get('o1', 'f1', async () => body('o1/f1'));
    const b = await cache.get('o2', 'f1', async () => body('o2/f1')); // same floor id, other org
    const c = await cache.get('o1', 'f2', async () => body('o1/f2'));
    const all = await cache.get('o1', null, async () => body('o1/all'));
    const literalNull = await cache.get('o1', 'null', async () => body('o1/"null"'));
    const rests = [a, b, c, all, literalNull].map((x) => x.rest.toString());
    expect(new Set(rests).size).toBe(5);
    expect(new Set([a, b, c, all, literalNull].map((x) => x.etag)).size).toBe(5);
    expect((await cache.get('o2', 'f1', async () => body('WRONG'))).rest.toString()).toContain(
      'o2/f1',
    );
    expect((await cache.get('o1', null, async () => body('WRONG'))).rest.toString()).toContain(
      'o1/all',
    );
  });

  it('a version bump invalidates only that organization', async () => {
    const { cache, versions } = setup();
    await cache.get('o1', 'f', async () => body('v1'));
    await cache.get('o2', 'f', async () => body('v1'));
    versions.bump('o1');
    expect((await cache.get('o1', 'f', async () => body('v2'))).rest.toString()).toContain('v2');
    expect((await cache.get('o2', 'f', async () => body('WRONG'))).rest.toString()).toContain('v1');
  });

  it('concurrent requests share ONE in-flight build', async () => {
    const { cache } = setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const produce = vi.fn(async () => {
      await gate;
      return body('x');
    });
    const calls = Array.from({ length: 50 }, () => cache.get('o', 'f', produce));
    release();
    const results = await Promise.all(calls);
    expect(produce).toHaveBeenCalledTimes(1);
    expect(new Set(results.map((r) => r.etag)).size).toBe(1);
    expect(cache.stats().shared).toBe(49);
  });

  it('a build that overlaps a write is not stored, and the next request rebuilds', async () => {
    let now = 0;
    const { cache, versions } = setup({ now: () => now });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const stale = cache.get('o', 'f', async () => {
      await gate; // reads old rows ...
      return body('old');
    });
    versions.bump('o'); // ... the write bumps before its commit ...
    now = 400; // (past the join window: a request this late must not share the old build)
    const fresh = await cache.get('o', 'f', async () => body('new')); // a new request must not join the old build
    release();
    await stale;
    expect(fresh.rest.toString()).toContain('new');
    // The old build finished last and must not have replaced the newer entry.
    const again = await cache.get('o', 'f', async () => body('WRONG'));
    expect(again.rest.toString()).toContain('new');
  });

  it('a build between a write and the second bump is dropped by the second bump', async () => {
    const { cache, versions } = setup();
    versions.bump('o'); // early bump at the write
    const racing = await cache.get('o', 'f', async () => body('pre-commit rows'));
    expect(racing.rest.toString()).toContain('pre-commit rows');
    versions.bump('o'); // after the commit
    const after = await cache.get('o', 'f', async () => body('committed rows'));
    expect(after.rest.toString()).toContain('committed rows');
  });

  it('does not cache a failed build and lets joiners see the error', async () => {
    const { cache } = setup();
    const boom = new Error('boom');
    const results = await Promise.allSettled([
      cache.get('o', 'f', async () => Promise.reject(boom)),
      cache.get('o', 'f', async () => body('never')),
    ]);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect((await cache.get('o', 'f', async () => body('ok'))).rest.toString()).toContain('ok');
    expect(cache.size()).toBe(1);
  });

  it('evicts the least recently used entry beyond the limit (500 by default)', async () => {
    expect(STATE_CACHE_MAX).toBe(500);
    const { cache } = setup({ max: 3 });
    for (const f of ['1', '2', '3']) await cache.get('o', f, async () => body(f));
    await cache.get('o', '1', async () => body('WRONG')); // touch 1: now 2 is the oldest
    await cache.get('o', '4', async () => body('4'));
    expect(cache.size()).toBe(3);
    const produce = vi.fn(async () => body('rebuilt'));
    await cache.get('o', '2', produce);
    expect(produce).toHaveBeenCalledTimes(1); // 2 was evicted
    const keep = vi.fn(async () => body('WRONG'));
    await cache.get('o', '1', keep);
    expect(keep).not.toHaveBeenCalled(); // 1 survived
  });

  it('drops entries older than the TTL (organizations that went away)', async () => {
    let now = 0;
    const { cache } = setup({ now: () => now, ttlMs: 1000 });
    await cache.get('o', 'f', async () => body('a'));
    now = 1001;
    const produce = vi.fn(async () => body('b'));
    await cache.get('o', 'f', produce);
    expect(produce).toHaveBeenCalledTimes(1);
  });

  it('warns (async, off the request path) when the gzip size is over the limit, once per hour per key', async () => {
    expect(STATE_GZIP_WARN_BYTES).toBe(40 * 1024);
    const onLarge = vi.fn();
    let now = 0;
    const { cache, versions } = setup({ gzipWarnBytes: 2000, onLarge, now: () => now });
    await cache.get('o', 'small', async () => body('tiny'));
    const noise = Array.from({ length: 400 }, (_, i) => `${i}-${Math.random().toString(36)}`).join(
      '|',
    );
    const big = async () => ({ ...body('big'), noise });
    await cache.get('o', 'big', big);
    expect(onLarge).not.toHaveBeenCalled(); // never synchronously inside get()
    await vi.waitFor(() => expect(onLarge).toHaveBeenCalledTimes(1));
    expect(onLarge.mock.calls[0]![0]).toBeGreaterThan(2000);
    expect(onLarge.mock.calls[0]![1]).toBe('o');
    versions.bump('o');
    now = 59 * 60_000;
    await cache.get('o', 'big', big); // a new build within the hour: no new warning
    await new Promise((r) => setTimeout(r, 50));
    expect(onLarge).toHaveBeenCalledTimes(1);
    versions.bump('o');
    now = 61 * 60_000;
    await cache.get('o', 'big', big);
    await vi.waitFor(() => expect(onLarge).toHaveBeenCalledTimes(2));
    expect(onLarge).toHaveBeenCalledTimes(2);
    await cache.get('o', 'small', async () => body('tiny'));
    await cache.get('other', 'big', big); // another key warns on its own
    await vi.waitFor(() => expect(onLarge).toHaveBeenCalledTimes(3));
  });

  it('measures BYTES, not characters: Cyrillic text of 1500 chars is over a 2000-byte limit', async () => {
    const onLarge = vi.fn();
    const { cache } = setup({ gzipWarnBytes: 2000, onLarge });
    const text = Array.from(
      { length: 1500 },
      (_, i) => String.fromCharCode(0x410 + ((i * 7) % 32)) + (i % 5),
    ).join('');
    const built = await cache.get('o', 'f', async () => ({ text }));
    expect(built.rest.byteLength).toBeGreaterThan(built.rest.toString().length);
  });

  it('is bounded by bytes too: the oldest entries go first', async () => {
    const { cache } = setup({ maxBytes: 300 });
    const fat = (t: string) => ({ t: t.repeat(100) });
    for (const f of ['1', '2', '3']) await cache.get('o', f, async () => fat(f));
    expect(cache.bytes()).toBeLessThanOrEqual(300);
    expect(cache.size()).toBeLessThan(3);
    const produce = vi.fn(async () => fat('3'));
    await cache.get('o', '3', produce);
    expect(produce).not.toHaveBeenCalled(); // the newest survived
    const old = vi.fn(async () => fat('1'));
    await cache.get('o', '1', old);
    expect(old).toHaveBeenCalledTimes(1);
  });

  it('a newer build sweeps the stale-version entries of the same organization only', async () => {
    const { cache, versions } = setup();
    await cache.get('o', 'f1', async () => body('a'));
    await cache.get('o', 'f2', async () => body('b'));
    await cache.get('p', 'f1', async () => body('c'));
    versions.bump('o');
    await cache.get('o', 'f1', async () => body('a2'));
    expect(cache.size()).toBe(2); // o/f1 (new) and p/f1; o/f2 was dropped eagerly
    const bytesNow = cache.bytes();
    expect(bytesNow).toBeGreaterThan(0);
  });

  it('a hit does not refresh the TTL', async () => {
    let now = 0;
    const { cache } = setup({ now: () => now, ttlMs: 1000 });
    await cache.get('o', 'f', async () => body('a'));
    now = 900;
    await cache.get('o', 'f', async () => body('WRONG')); // hit
    now = 1100;
    const produce = vi.fn(async () => body('b'));
    await cache.get('o', 'f', produce);
    expect(produce).toHaveBeenCalledTimes(1);
  });

  describe('joining a running build during a long write', () => {
    it('staggered requests under continuous bumps share a handful of builds and none is stored stale', async () => {
      // Fake timers: the 20 ms build and the 1 ms gap keep their ratio on any machine.
      vi.useFakeTimers();
      onTestFinished(() => void vi.useRealTimers());
      let now = 0;
      const { cache, versions } = setup({ now: () => now });
      let builds = 0;
      const slow = (tag: string) => async () => {
        builds++;
        await new Promise((r) => setTimeout(r, 20));
        return body(tag);
      };
      const pending: Promise<unknown>[] = [];
      for (let i = 0; i < 60; i++) {
        versions.bump('o'); // an import writing row after row
        now += 10; // 600 ms of continuous bumps
        pending.push(cache.get('o', 'f', slow(`b${i}`)));
        await vi.advanceTimersByTimeAsync(1);
      }
      await vi.advanceTimersByTimeAsync(100);
      await Promise.all(pending);
      expect(builds).toBeLessThanOrEqual(4); // one per build in flight, not one per request
      // The settle bump: nothing built under an older version is stored, so the next read rebuilds.
      versions.bump('o');
      const fresh = await cache.get('o', 'f', async () => body('after-settle'));
      expect(fresh.rest.toString()).toContain('after-settle');
      const again = await cache.get('o', 'f', async () => body('WRONG'));
      expect(again.rest.toString()).toContain('after-settle');
    });

    it('settledAt: an older-version build that started BEFORE the last settle is not joined', async () => {
      let now = 1000;
      let settled = 0;
      const { cache, versions } = setup({ now: () => now, settledAt: () => settled });
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const old = cache.get('o', 'f', async () => {
        await gate; // read the rows before the commit
        return body('pre-commit');
      });
      versions.bump('o'); // early bump
      now = 1100;
      settled = 1100; // committed + settled
      versions.bump('o');
      now = 1150; // inside the 300 ms window, but the build predates the settle
      const fresh = await cache.get('o', 'f', async () => body('post-commit'));
      expect(fresh.rest.toString()).toContain('post-commit');
      release();
      await old;
    });

    it('settledAt: a tie in the same millisecond is not trusted; a strictly later start is joined', async () => {
      let now = 1000;
      let settled = 1000; // equal to the build start
      const { cache, versions } = setup({ now: () => now, settledAt: () => settled });
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const first = cache.get('o', 'f', async () => {
        await gate;
        return body('first');
      });
      versions.bump('o');
      now = 1050;
      const tie = await cache.get('o', 'f', async () => body('rebuilt'));
      expect(tie.rest.toString()).toContain('rebuilt');
      release();
      await first;
      // A build that starts after the settle is joined by later requests of newer versions.
      cache.clear();
      settled = 1000;
      now = 1200;
      const p2 = cache.get('o', 'g', async () => {
        await gate;
        return body('second');
      });
      versions.bump('o');
      now = 1250;
      const joined = cache.get('o', 'g', async () => body('WRONG'));
      expect((await joined).rest.toString()).toContain('second');
      await p2;
    });

    it('a build older than the window is not joined', async () => {
      let now = 0;
      const { cache, versions } = setup({ now: () => now });
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const old = cache.get('o', 'f', async () => {
        await gate;
        return body('old');
      });
      versions.bump('o');
      now = 301;
      const fresh = await cache.get('o', 'f', async () => body('new'));
      expect(fresh.rest.toString()).toContain('new');
      release();
      await old;
    });
  });

  it('the ETag depends on the content only, not on the version', async () => {
    const { cache, versions } = setup();
    const a = await cache.get('o', 'f', async () => body('same'));
    versions.bump('o');
    const b = await cache.get('o', 'f', async () => body('same'));
    expect(b.etag).toBe(a.etag);
    expect(a.etag).toMatch(/^W\/"[0-9a-f]{16}"$/);
    const c = await cache.get('o', 'g', async () => body('different'));
    expect(c.etag).not.toBe(a.etag);
  });
});

describe('etagMatches / spliceState', () => {
  it('matches weakly, in lists, and with *', () => {
    const e = 'W/"abc"';
    expect(etagMatches(undefined, e)).toBe(false);
    expect(etagMatches('W/"abc"', e)).toBe(true);
    expect(etagMatches('"abc"', e)).toBe(true);
    expect(etagMatches('W/"x", W/"abc"', e)).toBe(true);
    expect(etagMatches('W/"x"', e)).toBe(false);
    expect(etagMatches('*', e)).toBe(true);
  });

  it('splices serverTime in front of the cached rest into valid JSON equal to the full state', async () => {
    const { cache } = setup();
    const full = { organization: { name: 'Лікарня "Х"' }, doctors: [{ id: 1 }] };
    const { rest } = await cache.get('o', null, async () => full);
    const out = spliceState('2026-01-05T12:00:00.000Z', rest).toString();
    expect(JSON.parse(out)).toEqual({ serverTime: '2026-01-05T12:00:00.000Z', ...full });
    expect(out.startsWith('{"serverTime":"2026-01-05T12:00:00.000Z",')).toBe(true);
  });

  it('an empty state `{}` still splices into valid JSON', () => {
    const out = spliceState('2026-01-05T12:00:00.000Z', Buffer.from('}'));
    expect(JSON.parse(out.toString())).toEqual({ serverTime: '2026-01-05T12:00:00.000Z' });
  });
});

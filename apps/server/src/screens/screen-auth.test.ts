import { describe, expect, it } from 'vitest';
import { createKnownTokens } from './known-tokens.js';
import { createScreenAuth } from './screen-auth.js';
import { createUnknownThrottle } from './unknown-throttle.js';
import { DEFAULT_LIMITS } from './limits.js';

const token = (i: number) => 'st_' + String(i).padStart(43, 'A');

describe('screen authentication of the WebSocket', () => {
  it('runs at most `concurrency` lookups at once; the rest queue and all finish', async () => {
    let running = 0;
    let peak = 0;
    const auth = createScreenAuth({
      concurrency: 4,
      known: createKnownTokens(),
      unknown: createUnknownThrottle(
        { ...DEFAULT_LIMITS, heartbeatUnknownPerMin: 1e6, heartbeatUnknownGlobalPerMin: 1e6 },
        Date.now,
      ),
      resolve: async () => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, 5));
        running -= 1;
        return { id: 's', organizationId: 'o', floorId: null, name: 'n' };
      },
    });
    const results = await Promise.all(
      Array.from({ length: 50 }, (_, i) => auth.authenticate(token(i), '1.1.1.1')),
    );
    expect(results.every((r) => r.ok)).toBe(true);
    expect(peak).toBe(4);
  });

  it('a failing lookup does not leave its place taken', async () => {
    let calls = 0;
    const auth = createScreenAuth({
      concurrency: 1,
      known: createKnownTokens(),
      unknown: createUnknownThrottle(
        { ...DEFAULT_LIMITS, heartbeatUnknownPerMin: 1e6, heartbeatUnknownGlobalPerMin: 1e6 },
        Date.now,
      ),
      resolve: async () => {
        calls += 1;
        if (calls === 1) throw new Error('db down');
        return null;
      },
    });
    await expect(auth.authenticate(token(1), 'ip')).rejects.toThrow('db down');
    await expect(auth.authenticate(token(2), 'ip')).resolves.toEqual({
      ok: false,
      reason: 'invalid',
    });
  });

  const open = () =>
    createUnknownThrottle(
      { ...DEFAULT_LIMITS, heartbeatUnknownPerMin: 1e6, heartbeatUnknownGlobalPerMin: 1e6 },
      Date.now,
    );
  const gate = () => {
    let release!: () => void;
    const p = new Promise<void>((r) => (release = r));
    return { wait: p, release };
  };
  const screen = { id: 's', organizationId: 'o', floorId: null, name: 'n' };

  it('a full queue refuses at once with `busy` and makes no lookup for the overflow', async () => {
    const g = gate();
    let calls = 0;
    const auth = createScreenAuth({
      concurrency: 1,
      maxQueue: 2,
      known: createKnownTokens(),
      unknown: open(),
      resolve: async () => {
        calls += 1;
        await g.wait;
        return screen;
      },
    });
    const pending = [1, 2, 3].map((i) => auth.authenticate(token(i), 'ip')); // 1 running + 2 queued
    const over = await auth.authenticate(token(4), 'ip');
    expect(over).toEqual({ ok: false, reason: 'busy' });
    g.release();
    expect((await Promise.all(pending)).every((r) => r.ok)).toBe(true);
    expect(calls).toBe(3);
  });

  it('a socket that died while queued costs no lookup', async () => {
    const g = gate();
    let calls = 0;
    const auth = createScreenAuth({
      concurrency: 1,
      known: createKnownTokens(),
      unknown: open(),
      resolve: async () => {
        calls += 1;
        await g.wait;
        return screen;
      },
    });
    let dead = false;
    const first = auth.authenticate(token(1), 'ip');
    const queued = auth.authenticate(token(2), 'ip', () => dead);
    dead = true;
    g.release();
    expect(await queued).toEqual({ ok: false, reason: 'gone' });
    expect((await first).ok).toBe(true);
    expect(calls).toBe(1);
    // already dead on arrival: not even queued
    expect(await auth.authenticate(token(3), 'ip', () => true)).toEqual({
      ok: false,
      reason: 'gone',
    });
  });

  it('charges the unknown budget before the lookup and refunds it when the screen exists', async () => {
    const g = gate();
    const unknown = createUnknownThrottle(
      { ...DEFAULT_LIMITS, heartbeatUnknownPerMin: 2, heartbeatUnknownGlobalPerMin: 1e6 },
      () => 0,
    );
    const auth = createScreenAuth({
      concurrency: 8,
      known: createKnownTokens(),
      unknown,
      resolve: async (t) => {
        await g.wait;
        return t === token(1) ? screen : null;
      },
    });
    // Three attempts in flight at once: the budget of 2 already holds for the third.
    const a = auth.authenticate(token(2), 'ip');
    const b = auth.authenticate(token(3), 'ip');
    expect(await auth.authenticate(token(4), 'ip')).toEqual({ ok: false, reason: 'throttled' });
    g.release();
    await Promise.all([a, b]);
    // A valid but not-yet-known token gets its charge back.
    const fresh = createUnknownThrottle(
      { ...DEFAULT_LIMITS, heartbeatUnknownPerMin: 1, heartbeatUnknownGlobalPerMin: 1e6 },
      () => 0,
    );
    const ok = createScreenAuth({
      known: createKnownTokens(),
      unknown: fresh,
      resolve: async () => screen,
    });
    expect((await ok.authenticate(token(1), 'ip')).ok).toBe(true);
    expect((await ok.authenticate(token(1), 'ip')).ok).toBe(true); // budget of 1 is still there
    expect(fresh.verdict('ip').ok).toBe(true);
  });

  describe('the unknown-token budget is refunded when the lookup says nothing about the token', () => {
    const budget1 = () =>
      createUnknownThrottle(
        { ...DEFAULT_LIMITS, heartbeatUnknownPerMin: 1, heartbeatUnknownGlobalPerMin: 1e6 },
        () => 0,
      );

    it('after a database failure', async () => {
      const unknown = budget1();
      let fail = true;
      const auth = createScreenAuth({
        known: createKnownTokens(),
        unknown,
        resolve: async () => {
          if (fail) throw new Error('db down');
          return null;
        },
      });
      await expect(auth.authenticate(token(1), 'ip')).rejects.toThrow('db down');
      fail = false;
      // budget of 1: the failed attempt must not have spent it
      expect(await auth.authenticate(token(2), 'ip')).toEqual({ ok: false, reason: 'invalid' });
    });

    it('after `busy` (queue full)', async () => {
      const g = gate();
      const auth = createScreenAuth({
        concurrency: 1,
        maxQueue: 0,
        known: createKnownTokens(),
        unknown: budget1(),
        resolve: async () => {
          await g.wait;
          return null;
        },
      });
      const first = auth.authenticate(token(1), 'a'); // runs; charges ip a
      const busy = auth.authenticate(token(2), 'b'); // refused at once
      expect(await busy).toEqual({ ok: false, reason: 'busy' });
      g.release();
      await first;
      // ip b got its charge back: its single attempt is available again
      expect(await auth.authenticate(token(3), 'b')).toEqual({ ok: false, reason: 'invalid' });
    });

    it('after `gone` (socket died while queued)', async () => {
      const g = gate();
      const auth = createScreenAuth({
        concurrency: 1,
        known: createKnownTokens(),
        unknown: budget1(),
        resolve: async () => {
          await g.wait;
          return null;
        },
      });
      let dead = false;
      const first = auth.authenticate(token(1), 'a');
      const queued = auth.authenticate(token(2), 'b', () => dead);
      dead = true;
      g.release();
      expect(await queued).toEqual({ ok: false, reason: 'gone' });
      await first;
      expect(await auth.authenticate(token(3), 'b')).toEqual({ ok: false, reason: 'invalid' });
    });
  });
});

describe('a refund after the window rolled', () => {
  it('does not eat an event of the new window', async () => {
    let now = 0;
    const unknown = createUnknownThrottle(
      { ...DEFAULT_LIMITS, heartbeatUnknownPerMin: 1, heartbeatUnknownGlobalPerMin: 1e6 },
      () => now,
    );
    const auth = createScreenAuth({
      known: createKnownTokens(),
      unknown,
      resolve: async () => {
        now = 61_000; // the minute rolls while the lookup runs
        unknown.record('1.1.1.1'); // another unknown attempt of the new window
        return { id: 's', organizationId: 'o', floorId: null, name: 'n' };
      },
    });
    expect((await auth.authenticate(token(1), '1.1.1.1')).ok).toBe(true);
    expect(unknown.verdict('1.1.1.1').ok).toBe(false);
  });
});

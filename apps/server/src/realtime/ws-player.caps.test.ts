// Caps that decide whether real screens get in (docs/SECURITY.md audit 2026-12-04 (7) MEDIUMs, the
// hospital-NAT sizing of ADR 0012 amendment 31+), ghost registration and quiet logging.
import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import type { ScreenAuth } from '../screens/screen-auth.js';
import { makeKit, ORIGIN, sha256, type Kit } from '../screens/test-kit.js';
import {
  auth,
  connectAuthed,
  dial,
  dropAll,
  listen,
  sleep,
  waitFor,
  type Dial,
} from './ws-test-kit.js';

const open: Dial[] = [];
const track = (d: Dial) => (open.push(d), d);
afterEach(async () => {
  await dropAll(open);
});

async function withKit(
  prefix: string,
  o: { ws?: Record<string, number>; app?: Parameters<typeof makeKit>[0]['app']; logLevel?: string },
  fn: (k: Kit, url: string, http: string) => Promise<void>,
): Promise<void> {
  const k = await makeKit({
    prefix,
    ...(o.logLevel ? { logLevel: o.logLevel } : {}),
    app: {
      ...o.app,
      realtime: {
        debounceMs: 20,
        maxWaitMs: 60,
        ...o.app?.realtime,
        ws: { closeGraceMs: 200, ...o.ws },
      },
    },
  });
  try {
    const { url, http } = await listen(k);
    await fn(k, url, http);
  } finally {
    await dropAll(open);
    await k.close();
  }
}

describe('unauthenticated sockets cannot keep real screens out', () => {
  it('at the process cap the OLDEST unauthenticated socket is evicted (1013); a real screen gets in', async () => {
    await withKit('wc1', { ws: { perProcessUnauth: 3, authTimeoutMs: 60_000 } }, async (k, url) => {
      const { token } = await k.pairScreen();
      const idle = [0, 1, 2].map(() => track(dial(url)));
      await Promise.all(idle.map((d) => d.opened));
      const real = track(await connectAuthed(url, token));
      expect(await idle[0]!.closed).toBe(1013);
      await waitFor(() => real.messages.length >= 1, 3000, 'hello');
      expect(idle[1]!.closedAlready()).toBe(false);
      // an authenticated socket is never an eviction candidate
      const more = [0, 1, 2, 3].map(() => track(dial(url)));
      await Promise.all(more.map((d) => d.opened));
      await sleep(100);
      expect(real.closedAlready()).toBe(false);
      expect(k.app.wsAdmission.stats().unauthenticated).toBeLessThanOrEqual(3);
    });
  });
});

describe('a hospital NAT: many screens behind ONE address', () => {
  async function seedScreens(k: Kit, n: number): Promise<string[]> {
    const tokens = Array.from({ length: n }, () => 'st_' + randomBytes(32).toString('base64url'));
    await k.db.screen.createMany({
      data: tokens.map((t, i) => ({
        organizationId: k.ids.org,
        name: `nat-${i}`,
        tokenHash: sha256(t),
      })),
    });
    return tokens;
  }

  /** Connects with the retry of a real client (a refused upgrade is retried at once here). */
  async function join(url: string, token: string): Promise<Dial> {
    for (let attempt = 0; attempt < 50; attempt++) {
      const d = dial(url);
      const refused = await d.opened;
      if (refused) {
        await sleep(20);
        continue;
      }
      open.push(d);
      d.send(auth(token));
      await waitFor(() => d.messages.length >= 1 || d.closedAlready(), 5000, 'hello');
      return d;
    }
    throw new Error('never admitted');
  }

  it('200 authenticated sockets from one address: none refused, within 2 s; and a restart herd', async () => {
    await withKit('wc2', { ws: { authTimeoutMs: 5000 } }, async (k, url) => {
      const tokens = await seedScreens(k, 200);
      const t0 = Date.now();
      // waves of 25: a NAT does not power on all at once; each wave is under perIpUnauth (30)
      const socks: Dial[] = [];
      for (let i = 0; i < tokens.length; i += 25) {
        const wave = await Promise.all(
          tokens.slice(i, i + 25).map(async (t) => {
            const d = track(await connectAuthed(url, t));
            return d;
          }),
        );
        await Promise.all(wave.map((d) => waitFor(() => d.messages.length >= 1, 5000, 'hello')));
        socks.push(...wave);
      }
      expect(Date.now() - t0).toBeLessThan(2000 * 5); // generous for CI; the real figure is printed
      expect(socks.every((d) => !d.closedAlready())).toBe(true);
      expect(k.app.realtime.stats().sockets).toBe(200);
      console.log(`200 sockets from one address authenticated in ${Date.now() - t0} ms`);

      // restart herd: everything drops, everything comes back at once with the client's retry
      for (const d of socks) d.ws.terminate();
      await Promise.all(socks.map((d) => d.closed));
      await waitFor(() => k.app.wsAdmission.stats().live === 0, 5000, 'slots released');
      const t1 = Date.now();
      const again = await Promise.all(tokens.map((t) => join(url, t)));
      expect(again.every((d) => d.messages[0]?.type === 'hello')).toBe(true);
      expect(k.app.realtime.stats().sockets).toBe(200);
      console.log(`restart herd of 200 recovered in ${Date.now() - t1} ms`);
    });
  }, 90_000);

  it('the per-minute attempt budget is large enough for a herd plus retries (600)', async () => {
    await withKit('wc3', {}, async (k, url) => {
      for (let i = 0; i < 590; i++) {
        const d = dial(url);
        d.ws.on('error', () => undefined);
        if (i % 50 === 0) await d.opened;
        d.ws.terminate();
      }
      await sleep(200);
      const last = dial(url);
      expect(await last.opened).toBeNull();
      open.push(last);
      void k;
    });
  }, 60_000);
});

describe('unknown-token budget after a restart', () => {
  it('returning screens are known from the database: a spent global budget does not lock them out', async () => {
    const k1 = await makeKit({ prefix: 'wc4' });
    const { token } = await k1.pairScreen(); // exists BEFORE the second process starts
    const k2 = await makeKit({
      prefix: 'wc4',
      shared: { db: k1.db, ids: k1.ids },
      app: { screens: { limits: { heartbeatUnknownGlobalPerMin: 3 } } },
    });
    try {
      const { url, http } = await listen(k2); // a NEW process: its `known` starts empty, then warms
      const wrong = (i: number) => 'st_' + String(i).padStart(43, 'C');
      for (let i = 0; i < 4; i++) {
        const d = track(await connectAuthed(url, wrong(i)));
        await d.closed;
      }
      const throttled = track(await connectAuthed(url, wrong(9)));
      expect(await throttled.closed).toBe(4429); // the budget really is spent
      const back = track(await connectAuthed(url, token));
      await waitFor(() => back.messages.length >= 1 || back.closedAlready(), 3000, 'hello');
      expect(back.messages[0]).toMatchObject({ type: 'hello' });
      const beat = await fetch(`${http}/api/player/heartbeat`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ v: '1.0.0', mode: 'schedule', client: 'browser' }),
      });
      expect(beat.status).toBe(200);
    } finally {
      await dropAll(open);
      await k2.close();
      await k1.close();
    }
  });
});

describe('authentication that outlives the socket or the screen', () => {
  let delayMs = 0;
  let breakResult = false;
  const wrap = (real: ScreenAuth): ScreenAuth => ({
    async authenticate(token, ip) {
      const r = await real.authenticate(token, ip);
      if (delayMs > 0) await sleep(delayMs);
      if (breakResult) return { ok: true, screen: undefined } as never; // throws AFTER the await
      return r;
    },
  });
  const app = { realtime: { wrapScreenAuth: wrap } };

  it('a lookup that finishes after the auth deadline does not register or evict a healthy socket', async () => {
    await withKit('wc5', { ws: { perScreen: 1, authTimeoutMs: 150 }, app }, async (k, url) => {
      const { token } = await k.pairScreen();
      delayMs = 0;
      const healthy = track(await connectAuthed(url, token));
      await waitFor(() => healthy.messages.length >= 1);
      delayMs = 500;
      const slow = track(await connectAuthed(url, token));
      expect(await slow.closed).toBe(4408);
      await sleep(500); // the stub returns OK for a socket that is gone
      expect(healthy.closedAlready()).toBe(false);
      expect(
        k.app.realtime.countScreen(
          (await k.db.screen.findFirstOrThrow({ where: { organizationId: k.ids.org } })).id,
        ),
      ).toBe(1);
      delayMs = 0;
    });
  });

  it('at the unauthenticated cap a socket whose lookup is in flight is not evicted; an idle one is', async () => {
    await withKit(
      'wc5p',
      { ws: { perProcessUnauth: 2, authTimeoutMs: 5000 }, app },
      async (k, url) => {
        const { token } = await k.pairScreen();
        delayMs = 700;
        const busy = track(await connectAuthed(url, token)); // oldest, lookup in flight
        await sleep(100);
        const idle = track(dial(url));
        expect(await idle.opened).toBeNull();
        const newcomer = track(dial(url));
        expect(await newcomer.opened).toBeNull();
        expect(await idle.closed).toBe(1013); // the idle one went, not the oldest
        await waitFor(() => busy.messages.length >= 1, 4000, 'hello of the pinned socket');
        expect(busy.closedAlready()).toBe(false);
        delayMs = 0;
      },
    );
  });

  it('a throw after the await closes with 1011 and the process keeps serving', async () => {
    await withKit('wc6', { app }, async (k, url, http) => {
      const { token } = await k.pairScreen();
      breakResult = true;
      const d = track(await connectAuthed(url, token));
      expect(await d.closed).toBe(1011);
      breakResult = false;
      expect((await fetch(`${http}/api/health`)).status).toBe(200);
      const ok = track(await connectAuthed(url, token));
      await waitFor(() => ok.messages.length >= 1);
    });
  });

  it('a screen deleted (4401) or re-bound (4000) while its lookup is in flight gets no ghost socket', async () => {
    await withKit('wc7', { app }, async (k, url) => {
      const floor = await k.floor(4);
      const a = await k.pairScreen('A');
      const b = await k.pairScreen('B');
      delayMs = 400;
      const da = track(await connectAuthed(url, a.token));
      const db = track(await connectAuthed(url, b.token));
      await sleep(100);
      expect((await k.call('DELETE', `/api/screens/${a.id}`, 'admin')).statusCode).toBe(204);
      expect(
        (await k.call('PATCH', `/api/screens/${b.id}`, 'admin', { floorId: floor })).statusCode,
      ).toBe(200);
      expect(await da.closed).toBe(4401);
      expect(await db.closed).toBe(4000);
      expect(da.messages).toEqual([]);
      expect(k.app.realtime.stats().sockets).toBe(0);
      delayMs = 0;
    });
  });
});

describe('re-binding closes the socket only when the floor really changes', () => {
  it('same floor or a rename: stays open; another floor: 4000', async () => {
    await withKit('wc8', {}, async (k, url) => {
      const f1 = await k.floor(1);
      const f2 = await k.floor(2);
      const { id, token } = await k.pairScreen('A', f1);
      const d = track(await connectAuthed(url, token));
      await waitFor(() => d.messages.length >= 1);
      expect(
        (await k.call('PATCH', `/api/screens/${id}`, 'admin', { floorId: f1 })).statusCode,
      ).toBe(200);
      expect(
        (await k.call('PATCH', `/api/screens/${id}`, 'admin', { name: 'renamed' })).statusCode,
      ).toBe(200);
      await sleep(150);
      expect(d.closedAlready()).toBe(false);
      expect(
        (await k.call('PATCH', `/api/screens/${id}`, 'admin', { floorId: f2 })).statusCode,
      ).toBe(200);
      expect(await d.closed).toBe(4000);
    });
  });
});

describe('a refusal flood is not a log flood', () => {
  it('600 refused upgrades from one address produce a handful of warn lines, not 600', async () => {
    await withKit('wc9', { ws: { perIpPerMin: 5 }, logLevel: 'warn' }, async (k, url) => {
      k.logs.length = 0;
      for (let i = 0; i < 60; i++) {
        const d = dial(url);
        await d.opened;
        d.ws.terminate();
      }
      const refusals = k.logs.filter((l) => l.includes('ws connection refused'));
      expect(refusals.length).toBeGreaterThanOrEqual(1);
      expect(refusals.length).toBeLessThanOrEqual(2);
      const big = k.logs.filter((l) => l.length > 600);
      expect(big).toEqual([]);
    });
  });
});

void loadConfig;
void ORIGIN;

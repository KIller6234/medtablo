// Limits, forged client IP and shutdown of GET /ws/player (ADR 0012 section 2), real sockets.
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { makeKit, ORIGIN, type Kit } from '../screens/test-kit.js';
import { auth, connectAuthed, dial, dropAll, listen, waitFor, type Dial } from './ws-test-kit.js';

const open: Dial[] = [];
const track = (d: Dial) => (open.push(d), d);
afterEach(async () => {
  await dropAll(open);
});

const cfg = (extra: Record<string, string> = {}) =>
  loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', CORS_ORIGINS: ORIGIN, ...extra });

/** A kit with its own limits; the callback gets a listening server. */
async function withKit(
  prefix: string,
  ws: Record<string, number>,
  fn: (k: Kit, url: string, http: string) => Promise<void>,
  app: Parameters<typeof makeKit>[0]['app'] = {},
): Promise<void> {
  const k = await makeKit({
    prefix,
    app: { ...app, realtime: { debounceMs: 20, maxWaitMs: 60, ws: { closeGraceMs: 200, ...ws } } },
  });
  try {
    const { url, http } = await listen(k);
    await fn(k, url, http);
  } finally {
    await dropAll(open);
    await k.close();
  }
}

const statusOf = async (d: Dial) => (await d.opened)?.status ?? 101;

describe('connection flood per IP', () => {
  it('attempts per minute: the 7th is a 429 with Retry-After, HTTP keeps serving, a minute later it works', async () => {
    await withKit('wl1', { perIpPerMin: 6 }, async (k, url, http) => {
      for (let i = 0; i < 6; i++) track(dial(url));
      const results = await Promise.all(open.map(statusOf));
      expect(results).toEqual([101, 101, 101, 101, 101, 101]);
      const over = dial(url);
      const refused = (await over.opened)!;
      expect(refused.status).toBe(429);
      expect(Number(refused.headers?.['retry-after'])).toBeGreaterThan(0);
      expect((await fetch(`${http}/api/health`)).status).toBe(200); // the rest of the system is fine
      k.clock.advance(61_000);
      const again = track(dial(url));
      expect(await again.opened).toBeNull();
    });
  });

  it('unauthenticated sockets per IP: the 3rd idle one is refused; authenticating frees a place', async () => {
    await withKit('wl2', { perIpUnauth: 2, authTimeoutMs: 60_000 }, async (k, url) => {
      const { token } = await k.pairScreen();
      const a = track(dial(url));
      const b = track(dial(url));
      await Promise.all([a.opened, b.opened]);
      expect(await statusOf(dial(url))).toBe(429);
      a.send(auth(token));
      await waitFor(() => a.messages.length >= 1);
      const c = track(dial(url));
      expect(await c.opened).toBeNull(); // a is authenticated now
    });
  });

  it('live sockets per IP: the (limit+1)th is refused, a closed one frees its place', async () => {
    await withKit('wl3', { perIpLive: 3 }, async (k, url) => {
      const a = track(dial(url));
      const b = track(dial(url));
      const c = track(dial(url));
      await Promise.all([a.opened, b.opened, c.opened]);
      expect(await statusOf(dial(url))).toBe(429);
      expect(k.app.wsAdmission.stats().live).toBe(3);
      a.ws.close();
      await a.closed;
      await waitFor(() => k.app.wsAdmission.stats().live === 2, 3000, 'the slot to be released');
      const d = track(dial(url));
      expect(await d.opened).toBeNull();
    });
  });
});

describe('forged client IP headers', () => {
  const forged = (i: number) => ({
    'CF-Connecting-IP': `203.0.113.${i}`,
    'X-Forwarded-For': `198.51.100.${i}`,
    'X-Real-IP': `192.0.2.${i}`,
  });

  it('from a non-Cloudflare peer they do not change the limiter key (Cloudflare mode ON)', async () => {
    await withKit(
      'wl4',
      { perIpPerMin: 4 },
      async (_k, url) => {
        const statuses: number[] = [];
        for (let i = 1; i <= 6; i++) {
          const d = dial(url, { headers: forged(i) });
          statuses.push(await statusOf(d));
          open.push(d);
        }
        expect(statuses).toEqual([101, 101, 101, 101, 429, 429]);
      },
      { config: cfg({ CLOUDFLARE_MODE: 'true' }) },
    );
  });

  it('with the flag OFF they are ignored too', async () => {
    await withKit('wl5', { perIpPerMin: 3 }, async (_k, url) => {
      const statuses: number[] = [];
      for (let i = 1; i <= 5; i++) {
        const d = dial(url, { headers: forged(i) });
        statuses.push(await statusOf(d));
        open.push(d);
      }
      expect(statuses).toEqual([101, 101, 101, 429, 429]);
    });
  });

  it('from a Cloudflare range the header IS the client: separate buckets per real client', async () => {
    await withKit(
      'wl6',
      { perIpPerMin: 2 },
      async (_k, url) => {
        // the test peer (127.0.0.1) is declared a Cloudflare edge
        const statuses: number[] = [];
        for (const ip of ['203.0.113.1', '203.0.113.1', '203.0.113.1', '203.0.113.2']) {
          const d = dial(url, { headers: { 'CF-Connecting-IP': ip } });
          statuses.push(await statusOf(d));
          open.push(d);
        }
        expect(statuses).toEqual([101, 101, 429, 101]);
      },
      { config: cfg({ CLOUDFLARE_MODE: 'true', CLOUDFLARE_CIDRS: '127.0.0.1/32' }) },
    );
  });
});

describe('screen, organization and process caps', () => {
  it('a new socket of the same screen replaces the old one (4000) at the per-screen cap', async () => {
    await withKit('wl7', { perScreen: 1 }, async (k, url) => {
      const { token } = await k.pairScreen();
      const first = track(await connectAuthed(url, token));
      await waitFor(() => first.messages.length >= 1);
      const second = track(await connectAuthed(url, token));
      expect(await first.closed).toBe(4000);
      await waitFor(() => second.messages.length >= 1);
      expect(second.closedAlready()).toBe(false);
      expect(
        k.app.realtime.countScreen(
          (await k.db.screen.findFirstOrThrow({ where: { organizationId: k.ids.org } })).id,
        ),
      ).toBe(1);
    });
  });

  it('two sockets per screen are allowed, the third evicts the oldest', async () => {
    await withKit('wl8', {}, async (k, url) => {
      const { token } = await k.pairScreen();
      const s = [0, 1, 2].map(() => track(dial(url)));
      for (const d of s) {
        await d.opened;
        d.send(auth(token));
        await waitFor(() => d.messages.length >= 1 || d.closedAlready());
      }
      expect(await s[0]!.closed).toBe(4000);
      expect(s[1]!.closedAlready()).toBe(false);
      expect(s[2]!.closedAlready()).toBe(false);
    });
  });

  it('per organization: another screen over the cap gets 4429 (and keeps its token)', async () => {
    await withKit('wl9', { perOrganization: 2, perScreen: 1 }, async (k, url) => {
      const a = await k.pairScreen('A');
      const b = await k.pairScreen('B');
      const c = await k.pairScreen('C');
      const da = track(await connectAuthed(url, a.token));
      const db = track(await connectAuthed(url, b.token));
      await waitFor(() => da.messages.length >= 1 && db.messages.length >= 1);
      const dc = track(await connectAuthed(url, c.token));
      expect(await dc.closed).toBe(4429);
      // a screen that already holds a place is replaced, not refused, at the cap
      const da2 = track(await connectAuthed(url, a.token));
      expect(await da.closed).toBe(4000);
      await waitFor(() => da2.messages.length >= 1);
    });
  });

  it('per process: authenticated sockets are capped (4429) and unauthenticated ones do not use that capacity', async () => {
    await withKit('wl10', { perProcess: 2, perScreen: 1 }, async (k, url) => {
      const a = await k.pairScreen('A');
      const b = await k.pairScreen('B');
      const c = await k.pairScreen('C');
      const idle = [0, 1, 2].map(() => track(dial(url))); // unauthenticated, outside the cap
      await Promise.all(idle.map((d) => d.opened));
      const da = track(await connectAuthed(url, a.token));
      const db = track(await connectAuthed(url, b.token));
      await waitFor(() => da.messages.length >= 1 && db.messages.length >= 1);
      const dc = track(await connectAuthed(url, c.token));
      expect(await dc.closed).toBe(4429);
    });
  });

  it('at the organization cap a screen that holds a socket replaces its OLDEST one instead of 4429', async () => {
    await withKit('wl12', { perOrganization: 2, perScreen: 2 }, async (k, url) => {
      const a = await k.pairScreen('A');
      const b = await k.pairScreen('B');
      const da = track(await connectAuthed(url, a.token));
      const db = track(await connectAuthed(url, b.token));
      await waitFor(() => da.messages.length >= 1 && db.messages.length >= 1);
      const da2 = track(await connectAuthed(url, a.token)); // the zombie reconnect
      expect(await da.closed).toBe(4000);
      await waitFor(() => da2.messages.length >= 1);
      expect(db.closedAlready()).toBe(false);
      expect(k.app.realtime.countOrganization(k.ids.org)).toBe(2);
    });
  });
});

describe('shutdown', () => {
  it('app.close() closes every socket (1001), leaves no connections, timers or pending work', async () => {
    const k = await makeKit({
      prefix: 'wl11',
      app: { realtime: { ws: { closeGraceMs: 500 } } },
    });
    const { url } = await listen(k);
    const { token } = await k.pairScreen();
    const live = track(await connectAuthed(url, token));
    const idle = track(dial(url));
    await Promise.all([live.opened, idle.opened]);
    await waitFor(() => live.messages.length >= 1);
    const t0 = Date.now();
    await k.close();
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(await live.closed).toBe(1001);
    expect(await idle.closed).toBe(1001);
    expect(k.app.realtime.stats()).toEqual({ sockets: 0, organizations: 0, screens: 0 });
    expect(k.app.websocketServer.clients.size).toBe(0);
    expect(k.app.changes.publisher.pendingCount()).toBe(0);
    expect(k.app.server.listening).toBe(false);
  });
});

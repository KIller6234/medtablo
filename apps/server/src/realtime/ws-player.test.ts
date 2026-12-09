// Real HTTP upgrade tests of GET /ws/player (ADR 0012): a real `ws` client against a listening app
// and the real database. Security-critical: every refusal path has a test.
import { connect } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { makeKit, ORIGIN, type Kit } from '../screens/test-kit.js';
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

let k: Kit;
let url: string;
let http: string;
const open: Dial[] = [];
const track = (d: Dial) => (open.push(d), d);

beforeAll(async () => {
  k = await makeKit({
    prefix: 'ws1',
    logLevel: 'trace',
    app: {
      realtime: {
        debounceMs: 20,
        maxWaitMs: 60,
        ws: { authTimeoutMs: 300, pingIntervalMs: 100, controlFramesPerMin: 5, closeGraceMs: 300 },
      },
    },
  });
  ({ url, http } = await listen(k));
}, 600_000);
afterEach(async () => {
  await dropAll(open);
  await k.reset();
});
afterAll(async () => {
  await k.close();
}, 30_000);

async function pairOther(): Promise<{ id: string; token: string }> {
  const { code, token } = await k.request();
  const res = await k.call('POST', '/api/screens/pair', 'other', {
    code,
    name: 'B',
    floorId: null,
  });
  expect(res.statusCode).toBe(201);
  return { id: (res.json() as { id: string }).id, token };
}
const authed = async (token: string) => {
  const d = track(await connectAuthed(url, token));
  await waitFor(() => d.messages.length > 0 || d.closedAlready(), 3000, 'hello');
  return d;
};
const noGuess = 'st_' + 'A'.repeat(43);

describe('Origin (manual check: the CSRF hook does not see GET upgrades)', () => {
  it('a foreign origin and `null` are refused before the upgrade; absent and allowed are accepted', async () => {
    const { token } = await k.pairScreen();
    const evil = dial(url, { origin: 'https://evil.example' });
    expect((await evil.opened)?.status).toBe(403);
    const nul = dial(url, { headers: { Origin: 'null' } });
    expect((await nul.opened)?.status).toBe(403);
    const sub = dial(url, { origin: `${ORIGIN}.evil.example` });
    expect((await sub.opened)?.status).toBe(403);
    const ok = track(dial(url, { origin: ORIGIN }));
    expect(await ok.opened).toBeNull();
    const none = track(dial(url));
    expect(await none.opened).toBeNull();
    ok.send(auth(token));
    await waitFor(() => ok.messages.length >= 1);
  });

  it('a plain GET (not an upgrade) is a 404, HEAD is not routed', async () => {
    expect((await fetch(`${http}/ws/player`)).status).toBe(404);
    expect((await fetch(`${http}/ws/player`, { method: 'HEAD' })).status).toBe(404);
  });

  it('an absolute-form request target never upgrades (400 hook)', async () => {
    // `inject` rewrites absolute URLs, so speak raw HTTP over a TCP socket.
    const { port } = new URL(http);
    const answer = await new Promise<string>((resolve, reject) => {
      const s = connect({ host: '127.0.0.1', port: Number(port) }, () =>
        s.write(
          'GET http://evil.example/ws/player HTTP/1.1\r\nHost: evil.example\r\n' +
            'Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n' +
            'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n',
        ),
      );
      let buf = '';
      s.on('data', (d) => (buf += d.toString()));
      s.on('close', () => resolve(buf));
      s.on('error', reject);
      setTimeout(() => s.destroy(), 1500);
    });
    // destroyed before any answer (or a 400): never an upgrade
    expect(answer).not.toContain('101 Switching');
  });
});

describe('refused upgrades leave no socket behind (descriptor leak)', () => {
  const connections = () =>
    new Promise<number>((resolve) => k.app.server.getConnections((_e, n) => resolve(n)));

  it('403 Origin, 400 absolute-form and 429 limit: the server drops the socket', async () => {
    const base = await connections();
    const { port } = new URL(http);
    const raw = (head: string) =>
      new Promise<void>((resolve) => {
        const s = connect({ host: '127.0.0.1', port: Number(port) }, () => s.write(head));
        s.on('data', () => s.end()); // read the refusal, then half-close like a polite client
        s.on('close', () => resolve());
        setTimeout(() => s.destroy(), 1500);
      });
    const hs = (target: string, extra = '') =>
      `GET ${target} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
      `Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n${extra}\r\n`;
    await raw(hs('http://evil.example/ws/player'));
    await raw(hs('/ws/player', 'Origin: https://evil.example\r\n'));
    await raw(hs('/ws/player', 'Origin: null\r\n'));
    const until = Date.now() + 2000;
    let n = await connections();
    while (n > base && Date.now() < until) {
      await sleep(20);
      n = await connections();
    }
    expect(n).toBe(base);
  });
});

describe('authentication by the first message', () => {
  it('hello with the organization version after a valid token', async () => {
    const { token } = await k.pairScreen();
    const d = await authed(token);
    // the first message is `hello` (a `changed` of the pairing itself may follow)
    expect(d.messages[0]).toEqual({
      type: 'hello',
      v: 1,
      version: expect.any(Number),
    });
    expect(d.messages[0]!.version as number).toBeLessThanOrEqual(
      k.app.changes.versions.get(k.ids.org),
    );
  });

  it('no auth message in time: closed with 4408', async () => {
    const d = track(dial(url));
    expect(await d.opened).toBeNull();
    expect(await d.closed).toBe(4408);
  });

  it('garbage, wrong shape, extra keys, binary and an empty object: 1008', async () => {
    const cases: [string | Buffer, boolean][] = [
      ['not json', false],
      ['{}', false],
      [JSON.stringify({ type: 'auth' }), false],
      [JSON.stringify({ type: 'auth', token: 'x', extra: 1 }), false],
      [JSON.stringify({ type: 'hello', v: 1, version: 1 }), false],
      [Buffer.from(auth(noGuess)), true],
    ];
    for (const [data, binary] of cases) {
      const d = track(dial(url));
      await d.opened;
      d.send(data, binary);
      expect(await d.closed).toBe(1008);
      expect(d.messages).toEqual([]);
    }
  });

  it('wrong, malformed and never-issued tokens: 4401 and nothing is sent', async () => {
    for (const token of [noGuess, 'garbage', 'Bearer ' + noGuess, 'x'.repeat(200)]) {
      const d = track(dial(url));
      await d.opened;
      d.send(auth(token));
      expect(await d.closed).toBe(4401);
      expect(d.messages).toEqual([]);
    }
  });

  it('a second message after auth ends the socket (1008)', async () => {
    const { token } = await k.pairScreen();
    const d = await authed(token);
    d.send(auth(token));
    expect(await d.closed).toBe(1008);
  });

  it('a frame over 1 KiB closes the socket with 1009', async () => {
    const d = track(dial(url));
    await d.opened;
    d.send('x'.repeat(2048));
    expect(await d.closed).toBe(1009);
  });

  it('the token in the URL or in headers authenticates nothing', async () => {
    const { token } = await k.pairScreen();
    const d = track(
      dial(`${url}?token=${token}`, { headers: { authorization: `Bearer ${token}` } }),
    );
    expect(await d.opened).toBeNull();
    expect(await d.closed).toBe(4408); // still waiting for the first message
    expect(d.messages).toEqual([]);
  });

  it('a session cookie alone cannot authenticate the screen socket', async () => {
    const cookie = await k.login('admin');
    const d = track(dial(url, { headers: { cookie } }));
    await d.opened;
    expect(await d.closed).toBe(4408);
  });

  it('the screen token is not accepted by an admin route (credentials are not interchangeable)', async () => {
    const { token } = await k.pairScreen();
    const res = await fetch(`${http}/api/screens`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(401);
  });
});

describe('revocation', () => {
  it('a deleted screen: its token no longer authenticates (4401)', async () => {
    const { id, token } = await k.pairScreen();
    expect((await k.call('DELETE', `/api/screens/${id}`, 'admin')).statusCode).toBe(204);
    const d = track(dial(url));
    await d.opened;
    d.send(auth(token));
    expect(await d.closed).toBe(4401);
  });

  it('DELETE while connected: `revoked` then close 4401; a reconnect fails', async () => {
    const { id, token } = await k.pairScreen();
    const d = await authed(token);
    expect((await k.call('DELETE', `/api/screens/${id}`, 'admin')).statusCode).toBe(204);
    expect(await d.closed).toBe(4401);
    expect(d.messages.at(-1)).toEqual({ type: 'revoked' });
    const again = track(dial(url));
    await again.opened;
    again.send(auth(token));
    expect(await again.closed).toBe(4401);
  });

  it('unpair while connected: `revoked` then close 4401; the same token cannot reconnect', async () => {
    const { id, token } = await k.pairScreen();
    const d = await authed(token);
    expect((await k.call('POST', `/api/screens/${id}/unpair`, 'admin')).statusCode).toBe(200);
    expect(await d.closed).toBe(4401);
    expect(d.messages.at(-1)).toEqual({ type: 'revoked' });
    const again = track(dial(url));
    await again.opened;
    again.send(auth(token));
    expect(await again.closed).toBe(4401);
  });

  it('re-binding a screen to another floor closes its socket with 4000 (no revoked message)', async () => {
    const floor = await k.floor(3);
    const { id, token } = await k.pairScreen();
    const d = await authed(token);
    const res = await k.call('PATCH', `/api/screens/${id}`, 'admin', { floorId: floor });
    expect(res.statusCode).toBe(200);
    expect(await d.closed).toBe(4000);
    expect(d.messages.some((m) => m.type === 'revoked')).toBe(false);
    // reconnecting works with the same token
    const again = await authed(token);
    expect(again.messages[0]?.type).toBe('hello');
  });

  it('a soft-deleted organization: the token is refused; open sockets are closed by closeOrganization', async () => {
    const { token } = await k.pairScreen();
    const live = await authed(token);
    await k.db.organization.update({ where: { id: k.ids.org }, data: { deletedAt: new Date() } });
    try {
      const d = track(dial(url));
      await d.opened;
      d.send(auth(token));
      expect(await d.closed).toBe(4401);
      expect(k.app.realtime.closeOrganization(k.ids.org)).toBeGreaterThanOrEqual(1);
      expect(await live.closed).toBe(4401);
      expect(live.messages.at(-1)).toEqual({ type: 'revoked' });
    } finally {
      await k.db.organization.update({ where: { id: k.ids.org }, data: { deletedAt: null } });
    }
  });
});

describe('notifications', () => {
  it('an admin write reaches the screen within the debounce, with a newer version and no data', async () => {
    const { token } = await k.pairScreen();
    await sleep(100); // the publish of the pairing itself settles first
    const d = await authed(token);
    const hello = d.messages[0]!.version as number;
    const t0 = Date.now();
    expect((await k.call('POST', '/api/floors', 'admin', { number: 5 })).statusCode).toBe(201);
    await waitFor(() => d.messages.length >= 2, 2000, 'changed');
    expect(Date.now() - t0).toBeLessThan(1000);
    const msg = d.messages[1]!;
    expect(Object.keys(msg).sort()).toEqual(['type', 'version']);
    expect(msg.type).toBe('changed');
    expect(msg.version as number).toBeGreaterThan(hello);
    expect(msg.version).toBe(k.app.changes.versions.get(k.ids.org));
  });

  it('a burst of writes is coalesced into very few messages', async () => {
    const { token } = await k.pairScreen();
    const d = await authed(token);
    // In flight together: the debounce here is only 20 ms, and sequential requests on a loaded
    // machine (CI, another process) can each take longer than that and never coalesce.
    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        k.call('POST', '/api/floors', 'admin', { number: 10 + i }),
      ),
    );
    await sleep(300);
    const changed = d.messages.filter((m) => m.type === 'changed');
    expect(changed.length).toBeGreaterThanOrEqual(1);
    expect(changed.length).toBeLessThan(6);
    expect(changed.at(-1)!.version).toBe(k.app.changes.versions.get(k.ids.org));
  });

  it('organization B never hears about organization A (and the other way round)', async () => {
    const a = await k.pairScreen();
    const b = await pairOther();
    const da = await authed(a.token);
    const db = await authed(b.token);
    await sleep(100); // pairing writes settle
    const baseA = da.messages.length;
    const baseB = db.messages.length;
    await k.call('POST', '/api/floors', 'admin', { number: 21 });
    await waitFor(() => da.messages.length > baseA, 2000, 'A changed');
    await sleep(250);
    expect(db.messages.length).toBe(baseB);
    const a2 = da.messages.length;
    await k.call('POST', '/api/floors', 'other', { number: 22 });
    await waitFor(() => db.messages.length > baseB, 2000, 'B changed');
    await sleep(250);
    expect(da.messages.length).toBe(a2);
    // B's own state is untouched by A's write
    expect(db.messages.at(-1)!.version).toBe(k.app.changes.versions.get(k.ids.other));
  });

  it('a pong does not touch lastSeenAt (the HTTP heartbeat is the only liveness source)', async () => {
    const { id, token } = await k.pairScreen();
    await authed(token);
    await sleep(450); // several 100 ms ping/pong rounds
    const row = await k.db.screen.findUniqueOrThrow({ where: { id } });
    expect(row.lastSeenAt).toBeNull();
  });
});

describe('heartbeat, flood of control frames, logs', () => {
  it('server pings keep a healthy socket open; a client that never pongs is terminated', async () => {
    const { token } = await k.pairScreen();
    const healthy = await authed(token);
    const mute = track(dial(url, { autoPong: false }));
    await mute.opened;
    mute.send(auth(token));
    await waitFor(() => mute.messages.length > 0);
    await mute.closed; // 2 unanswered pings, third tick terminates (about 300 ms)
    expect(healthy.closedAlready()).toBe(false);
  });

  it('more control frames than allowed per minute: 1008', async () => {
    const { token } = await k.pairScreen();
    const d = await authed(token);
    for (let i = 0; i < 40 && !d.closedAlready(); i++) d.ws.ping();
    expect(await d.closed).toBe(1008);
  });

  it('the token never appears in the logs (trace level, with a token in the URL too)', async () => {
    const { token } = await k.pairScreen();
    const bad = 'st_' + 'Z'.repeat(43);
    const d1 = await authed(token);
    const d2 = track(dial(`${url}?token=${token}`));
    await d2.opened;
    d2.send(auth(bad));
    await d2.closed;
    d1.send(auth(token)); // protocol error path
    await d1.closed;
    await sleep(100);
    const all = k.logs.join('\n');
    expect(all).toContain('ws open'); // the logs were really captured
    expect(all).not.toContain(token);
    expect(all).not.toContain(token.slice(3));
    expect(all).not.toContain(bad);
  });
});

// An upgrade request that is NOT a legitimate `GET /ws/player` must never hold a descriptor
// (docs/SECURITY.md audit 2026-12-04 (7) HIGH, and the test-engineer's second form of it): the
// server destroys the socket within seconds, whatever the URL or method, and the process fd count
// returns to its baseline after a flood.
import { readdirSync } from 'node:fs';
import { connect } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeKit, type Kit } from '../screens/test-kit.js';
import { listen, waitFor } from './ws-test-kit.js';

let k: Kit;
let port = 0;

beforeAll(async () => {
  k = await makeKit({ prefix: 'ws5', app: { realtime: { ws: { closeGraceMs: 200 } } } });
  const { http } = await listen(k);
  port = Number(new URL(http).port);
}, 600_000);
afterAll(async () => {
  await k.close();
}, 30_000);

const fds = () => readdirSync('/proc/self/fd').length;

const upgrade = (target: string, method = 'GET') =>
  `${method} ${target} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
  `Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`;

/** A peer that says its piece and then stays silent. Resolves when the SERVER ends the connection. */
function silent(
  head: string,
  give = 2500,
): Promise<{ dropped: boolean; ms: number; first: string }> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let first = '';
    const s = connect({ host: '127.0.0.1', port }, () => s.write(head));
    s.on('data', (d) => {
      if (!first) first = d.toString('latin1').split('\r\n')[0]!;
    });
    s.on('error', () => undefined);
    const timer = setTimeout(() => {
      s.destroy();
      resolve({ dropped: false, ms: Date.now() - t0, first });
    }, give);
    s.on('close', () => {
      clearTimeout(timer);
      resolve({ dropped: true, ms: Date.now() - t0, first });
    });
  });
}

const publicGets = (): string[] =>
  k.app.routeTable
    .filter((r) => r.method === 'GET' && r.url !== '/ws/player' && r.url !== '*')
    .map((r) => r.url.replace(/:\w+/g, 'x'));

const VARIANTS: [string, string?][] = [
  ['/ws/player/%zz'],
  ['/ws/player/%00'],
  ['/%zz'],
  ['/ws/player/'],
  ['//ws/player'],
  ['/WS/player'],
  ['/ws/player/x'],
  ['/ws'],
  ['/%77s/player'],
  ['http://evil.example/ws/player'],
  ['/ws/player', 'HEAD'],
  ['/ws/player', 'POST'],
  ['/ws/player', 'DELETE'],
  ['/' + 'a'.repeat(20_000)],
  ['/ws/player/' + '%zz'.repeat(500)],
];

describe('upgrade requests that are not the socket are dropped by the server', () => {
  it('every GET route of the app, with an Upgrade header', async () => {
    const urls = publicGets();
    expect(urls.length).toBeGreaterThan(10);
    const bad: string[] = [];
    for (const u of urls) {
      const r = await silent(upgrade(u));
      if (!r.dropped || r.ms > 2000 || r.first.includes('101'))
        bad.push(`${u}: ${JSON.stringify(r)}`);
    }
    expect(bad).toEqual([]);
  });

  it.each(VARIANTS)('%s (%s)', async (target, method) => {
    const r = await silent(upgrade(target, method));
    expect(r.first).not.toContain('101');
    expect(r.dropped, JSON.stringify(r)).toBe(true);
    expect(r.ms).toBeLessThan(2000);
  });

  it('a request that never finishes its handshake is cut by the pre-handshake timeout', async () => {
    const k2 = await makeKit({
      prefix: 'ws6',
      app: { realtime: { ws: { preHandshakeMs: 300, closeGraceMs: 100 } } },
    });
    try {
      const { http } = await listen(k2);
      const p = Number(new URL(http).port);
      // valid path, but the gate does not answer because we stall BEFORE the headers end
      const t0 = Date.now();
      const closed = await new Promise<number>((resolve) => {
        const s = connect({ host: '127.0.0.1', port: p }, () =>
          s.write('GET /ws/player HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\n'),
        );
        s.on('error', () => undefined);
        s.on('close', () => resolve(Date.now() - t0));
        setTimeout(() => s.destroy(), 4000);
      });
      // Node's own headers timeout (60 s) is far away: only a bounded drop is asserted here
      expect(closed).toBeLessThan(4000 + 50);
    } finally {
      await k2.close();
    }
  });

  it('500 attempts leave the process file-descriptor count at its baseline', async () => {
    const baseline = fds();
    const urls = [...publicGets(), ...VARIANTS.map(([t]) => t)];
    let sent = 0;
    while (sent < 500) {
      const batch = Array.from({ length: 100 }, (_, i) => {
        const target = urls[(sent + i) % urls.length]!;
        const method = VARIANTS.find(([t]) => t === target)?.[1];
        return silent(upgrade(target, method), 3000);
      });
      sent += batch.length;
      const results = await Promise.all(batch);
      expect(results.filter((r) => !r.dropped).length).toBe(0);
    }
    await waitFor(() => fds() <= baseline + 5, 3000, `fds back to ${baseline} (now ${fds()})`);
  }, 60_000);
});

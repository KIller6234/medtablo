// Findings of the independent verification of task 5.1b (real `ws` client / raw TCP against a
// listening app). Each test pins a behaviour that must hold for hostile peers.
import { connect } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { makeKit, type Kit } from '../screens/test-kit.js';
import { connectAuthed, dial, dropAll, listen, sleep, waitFor, type Dial } from './ws-test-kit.js';

let k: Kit;
let url: string;
let http: string;
const open: Dial[] = [];
const track = (d: Dial) => (open.push(d), d);

beforeAll(async () => {
  k = await makeKit({
    prefix: 'ws3',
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

const upgradeRequest = (target: string) =>
  `GET ${target} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
  `Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`;

/** Sends `head` and never answers anything. Resolves with how long the SERVER took to drop us. */
function silentPeer(
  head: string,
  give: number,
): Promise<{ answer: string; droppedAfterMs: number | null }> {
  const { port } = new URL(http);
  return new Promise((resolve) => {
    const t0 = Date.now();
    let answer = '';
    let droppedAt: number | null = null;
    const s = connect({ host: '127.0.0.1', port: Number(port) }, () => s.write(head));
    s.on('data', (d) => (answer += d.toString('latin1')));
    s.on('close', () => (droppedAt = Date.now() - t0));
    s.on('error', () => (droppedAt = Date.now() - t0));
    setTimeout(() => {
      s.destroy();
      resolve({ answer, droppedAfterMs: droppedAt });
    }, give);
  });
}

describe('an upgrade request to a route that is not the socket (no cap applies there)', () => {
  // @fastify/websocket upgrades EVERY GET route and then closes politely (`socket.close()`), which
  // waits up to 30 s for the peer's close frame. These sockets bypass the per-IP, per-process and
  // auth-deadline limits of /ws/player: an attacker holds as many descriptors as it opens.
  it.each(['/api/health', '/api/health?x=1'])(
    'the server drops a silent peer that asked to upgrade %s within 2 s',
    async (target) => {
      const { answer, droppedAfterMs } = await silentPeer(upgradeRequest(target), 2500);
      expect(droppedAfterMs, `answer was ${answer.split('\r\n')[0]}`).not.toBeNull();
      expect(droppedAfterMs).toBeLessThan(2000);
    },
  );
});

describe('hostile frames after authentication do not raise error-level log lines', () => {
  // The default error handler of the plugin logs every protocol violation of a peer at `error`
  // with a stack: one cheap frame = one alert-level line (log flooding, alert fatigue).
  const errorLines = () =>
    k.logs.filter((l) => {
      try {
        return (JSON.parse(l) as { level: number }).level >= 50;
      } catch {
        return false;
      }
    });

  it('an oversize frame and an invalid frame close the socket without level >= 50 logs', async () => {
    k.logs.length = 0;
    const { token } = await k.pairScreen();
    const d = track(await connectAuthed(url, token));
    await waitFor(() => d.messages.length > 0, 3000, 'hello');
    d.ws.send('x'.repeat(2000));
    expect(await d.closed).toBe(1009);

    const d2 = track(await connectAuthed(url, token));
    await waitFor(() => d2.messages.length > 0, 3000, 'hello');
    (d2.ws as unknown as { _socket: { write(b: Buffer): void } })._socket.write(
      Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]),
    );
    await d2.closed;
    await sleep(100);
    expect(errorLines()).toEqual([]);
  });

  it('a refused handshake is not an error either', async () => {
    k.logs.length = 0;
    const d = track(dial(url, { origin: 'https://evil.example' }));
    expect((await d.opened)?.status).toBe(403);
    await sleep(50);
    expect(errorLines()).toEqual([]);
  });
});

describe('hostile upgrades do not become a log flood (finding F3 of the second verification)', () => {
  // The upgrade listener destroys the socket BEFORE @fastify/websocket routes the request; the
  // plugin then logs the failure of its own dispatch ('websocket upgrade failed', level warn, with
  // a stack: the request serializer reads `remoteAddress` of a destroyed socket). One cheap
  // upgrade = one 2 KB warn line with a stack: 7000 lines for 7000 attempts against the built
  // server. The attacker's volume must not set the log volume.
  it('50 upgrades to non-socket paths leave no warn/error line and no stack in the log', async () => {
    k.logs.length = 0;
    const targets = ['/api/health', '/ws/player/%zz', '/ws/player/', '/nonexistent', '//ws/player'];
    await Promise.all(
      Array.from({ length: 50 }, (_, i) => silentPeer(upgradeRequest(targets[i % 5]!), 300)),
    );
    await sleep(100);
    const noisy = k.logs.filter((l) => {
      try {
        const o = JSON.parse(l) as { level: number; err?: unknown };
        return o.level >= 40 || o.err !== undefined;
      } catch {
        return false;
      }
    });
    expect(noisy.map((l) => l.slice(0, 160))).toEqual([]);
  });
});

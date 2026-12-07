// The player's realtime client (session + state-sync + realtime) against the REAL server and
// database: an admin edit reaches the board over the WebSocket well within 5 s, a deleted screen
// goes back to the pairing code, stop() leaves no socket on the server. The unit tests of the
// scheduler (fake timers) live next to the code in apps/player/src/session.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createApi } from '../apps/player/src/session/api.js';
import { createPlayerSession, type SessionSnapshot } from '../apps/player/src/session/session.js';
import { createTokenStore } from '../apps/player/src/session/storage.js';
import { makeKit, type Kit } from '../apps/server/src/screens/test-kit.js';
import { listen, waitFor } from '../apps/server/src/realtime/ws-test-kit.js';

let k: Kit;
let http: string;
let wsUrl: string;
const stops: (() => void)[] = [];

beforeAll(async () => {
  k = await makeKit({ prefix: 'prt', app: { realtime: { debounceMs: 20, maxWaitMs: 60 } } });
  const { url, http: h } = await listen(k);
  wsUrl = url;
  http = h;
}, 600_000);
afterEach(async () => {
  for (const s of stops.splice(0)) s();
  await k.reset();
});
afterAll(async () => {
  await k.close();
}, 30_000);

function boot(token: string) {
  const store = createTokenStore(null);
  store.set(token);
  const snaps: SessionSnapshot[] = [];
  const session = createPlayerSession({
    api: createApi((path, init) => fetch(`${http}${String(path)}`, init)),
    store,
    wsUrl,
    // `ws` implements the handler properties the player uses
    makeSocket: (u) => {
      const ws = new WebSocket(u);
      // Node's `ws` emits 'error' when closed while CONNECTING (a browser does not); the player
      // clears its own handlers on detach, so without this listener the event is uncaught.
      ws.on('error', () => {});
      return ws as unknown as ReturnType<
        NonNullable<Parameters<typeof createPlayerSession>[0]['makeSocket']>
      >;
    },
    env: null,
  });
  const unsub = session.subscribe((s) => snaps.push(s));
  session.start();
  stops.push(() => {
    unsub();
    session.stop();
  });
  return { snaps, session, store, last: () => snaps[snaps.length - 1]! };
}

describe('player realtime client against the real server', () => {
  it('an admin edit reaches the board within 5 s over the socket (no 30 s poll involved)', async () => {
    const { token } = await k.pairScreen();
    const b = boot(token);
    await waitFor(() => b.last().state !== null, 5000, 'first state');
    await waitFor(() => k.app.wsAdmission.stats().live === 1, 5000, 'socket authenticated');
    const before = b.last().state!.organization.name;
    const t0 = Date.now();
    const res = await k.call('PUT', '/api/organization', 'admin', {
      name: 'Нова назва закладу',
      subtitle: '',
    });
    expect(res.statusCode).toBe(200);
    await waitFor(() => b.last().state?.organization.name === 'Нова назва закладу', 5000, 'board');
    expect(before).not.toBe('Нова назва закладу');
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it('a deleted screen falls back to the pairing code', async () => {
    const { id, token } = await k.pairScreen();
    const b = boot(token);
    await waitFor(() => b.last().phase === 'board' && b.last().state !== null, 5000, 'board');
    await waitFor(() => k.app.wsAdmission.stats().live === 1, 5000, 'socket');
    expect((await k.call('DELETE', `/api/screens/${id}`, 'admin')).statusCode).toBe(204);
    await waitFor(() => b.last().phase === 'pairing' && b.last().code !== null, 5000, 'pairing');
    expect(b.store.get()).not.toBe(token);
  });

  it('stop() leaves no socket on the server', async () => {
    const { token } = await k.pairScreen();
    const b = boot(token);
    await waitFor(() => k.app.wsAdmission.stats().live === 1, 5000, 'socket');
    b.session.stop();
    await waitFor(() => k.app.wsAdmission.stats().live === 0, 3000, 'socket closed');
  });
});

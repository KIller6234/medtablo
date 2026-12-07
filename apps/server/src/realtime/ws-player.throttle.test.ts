// The unknown-token budget on the WebSocket door (ADR 0012 section 2): the same budget as the HTTP
// heartbeat/state routes, spent only by well-formed tokens that did not match a screen.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { makeKit, type Kit } from '../screens/test-kit.js';
import { auth, connectAuthed, dial, dropAll, listen, waitFor, type Dial } from './ws-test-kit.js';

let k: Kit;
let url: string;
let http: string;
const open: Dial[] = [];
const track = (d: Dial) => (open.push(d), d);

beforeAll(async () => {
  k = await makeKit({
    prefix: 'ws4',
    app: {
      screens: { limits: { heartbeatUnknownPerMin: 3 } },
      realtime: { debounceMs: 20, maxWaitMs: 60, ws: { authTimeoutMs: 1000, closeGraceMs: 300 } },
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

const wrong = (i: number) => 'st_' + String(i).padStart(43, 'B');
const tryToken = async (token: string): Promise<number> => {
  const d = track(await connectAuthed(url, token));
  return d.closed;
};

describe('throttled WebSocket authentication', () => {
  it('well-formed wrong tokens spend the budget: the next one is 4429, not 4401', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push(await tryToken(wrong(i)));
    expect(codes).toEqual([4401, 4401, 4401, 4429, 4429]);
  });

  it('malformed tokens never reach the database and never spend the budget', async () => {
    for (let i = 0; i < 8; i++) expect(await tryToken(`nope${i}`)).toBe(4401);
    expect(await tryToken(wrong(1))).toBe(4401); // budget untouched: still the first real miss
  });

  it('the budget is shared with HTTP: spent on the socket, the heartbeat of an unknown token is 429', async () => {
    for (let i = 0; i < 3; i++) await tryToken(wrong(i));
    const res = await fetch(`${http}/api/player/heartbeat`, {
      method: 'POST',
      headers: { authorization: `Bearer ${wrong(9)}`, 'content-type': 'application/json' },
      body: JSON.stringify({ v: '1.0.0', mode: 'schedule', client: 'browser' }),
    });
    expect(res.status).toBe(429);
  });

  it('a token this process has seen succeed still authenticates while the IP is throttled', async () => {
    const { token } = await k.pairScreen();
    const first = track(await connectAuthed(url, token));
    await waitFor(() => first.messages.length > 0, 3000, 'hello');
    for (let i = 0; i < 4; i++) await tryToken(wrong(i)); // the budget is gone
    expect(await tryToken(wrong(7))).toBe(4429);
    const again = track(dial(url));
    expect(await again.opened).toBeNull();
    again.send(auth(token));
    await waitFor(() => again.messages.length > 0, 3000, 'hello after throttle');
    expect(again.messages[0]).toMatchObject({ type: 'hello' });
  });
});

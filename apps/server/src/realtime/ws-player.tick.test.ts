// `tick`: the application keep-alive of /ws/player (a browser cannot see protocol pings, so a
// half-open socket is only detectable by a message that must keep arriving). Real ws client.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { makeKit, type Kit } from '../screens/test-kit.js';
import { connectAuthed, dropAll, listen, waitFor, type Dial } from './ws-test-kit.js';

let k: Kit;
let url: string;
const open: Dial[] = [];

beforeAll(async () => {
  k = await makeKit({
    prefix: 'wst',
    app: { realtime: { debounceMs: 20, maxWaitMs: 60, ws: { tickIntervalMs: 150 } } },
  });
  ({ url } = await listen(k));
}, 600_000);
afterEach(async () => {
  await dropAll(open);
  await k.reset();
});
afterAll(async () => {
  await k.close();
}, 30_000);

describe('tick', () => {
  it('arrives on a quiet socket at the configured cadence with the current version', async () => {
    const { token } = await k.pairScreen();
    const d = await connectAuthed(url, token);
    open.push(d);
    await waitFor(() => d.messages.filter((m) => m.type === 'tick').length >= 3, 3000, 'ticks');
    const version = k.app.changes.versions.get(k.ids.org);
    const ticks = d.messages.filter((m) => m.type === 'tick');
    expect(ticks.at(-1)).toEqual({ type: 'tick', version });
    expect(d.messages[0]!.type).toBe('hello');
  });

  it('a tick carries a newer version than hello after a write (cheap resync)', async () => {
    const { token } = await k.pairScreen();
    const d = await connectAuthed(url, token);
    open.push(d);
    await waitFor(() => d.messages.length > 0, 3000, 'hello');
    const v0 = d.messages[0]!.version as number;
    await k.call('POST', '/api/floors', 'admin', { number: 31 });
    await waitFor(
      () => d.messages.some((m) => m.type === 'tick' && (m.version as number) > v0),
      3000,
      'tick',
    );
  });
});

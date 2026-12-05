// Deleting a screen makes its token "unknown" again (INFO finding of the 5.1b verification): a
// guess at the revoked token is charged to the unknown-token budget from the very first request.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeKit, type Kit } from './test-kit.js';

let k: Kit;
beforeAll(async () => {
  k = await makeKit({
    prefix: 'known-rev',
    app: { screens: { limits: { heartbeatUnknownPerMin: 1 } } },
  });
}, 600_000);
afterAll(() => k.close());

const GOOD = { v: '1.0.0', mode: 'schedule', client: 'browser' };

describe('screen deletion and the known-token set', () => {
  it('the first request with the deleted token spends the budget (the second is throttled)', async () => {
    const s = await k.pairScreen();
    expect(
      (await k.player('POST', '/api/player/heartbeat', { token: s.token, payload: GOOD }))
        .statusCode,
    ).toBe(200); // now `known`
    expect((await k.call('DELETE', `/api/screens/${s.id}`, 'admin')).statusCode).toBe(204);
    const first = await k.player('POST', '/api/player/heartbeat', {
      token: s.token,
      payload: GOOD,
    });
    expect(first.statusCode).toBe(401);
    const second = await k.player('POST', '/api/player/heartbeat', {
      token: s.token,
      payload: GOOD,
    });
    expect(second.statusCode).toBe(429);
  });
});

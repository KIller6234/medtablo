// The tick timer must die with the app: no tick (and no timer keeping work alive) after close.
import { describe, expect, it, vi } from 'vitest';
import { makeKit } from '../screens/test-kit.js';
import { sleep } from './ws-test-kit.js';

describe('tick timer teardown', () => {
  it('registry.tick runs while the app is open and never after app.close()', async () => {
    const k = await makeKit({
      prefix: 'wsc',
      app: { realtime: { ws: { tickIntervalMs: 40 } } },
    });
    const spy = vi.spyOn(k.app.realtime, 'tick');
    await sleep(200);
    expect(spy.mock.calls.length).toBeGreaterThanOrEqual(2);
    await k.close();
    const after = spy.mock.calls.length;
    await sleep(250);
    expect(spy.mock.calls.length).toBe(after);
  }, 600_000);
});

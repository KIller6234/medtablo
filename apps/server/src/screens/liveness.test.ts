import { SCREEN_LIMITS } from '@medtablo/shared';
import { describe, expect, it } from 'vitest';
import { FLUSH_INTERVAL_MS, createLiveness, statusAt, type Beat } from './liveness.js';

const BEAT: Beat = { v: '1.0.0', mode: 'schedule', client: 'browser' };

function make(opts: { failWrites?: () => boolean } = {}) {
  let now = 1_000_000;
  const writes: { id: string; at: number }[] = [];
  const errors: unknown[] = [];
  const l = createLiveness({
    clock: () => now,
    write: async (id, _org, at) => {
      if (opts.failWrites?.()) throw new Error('db down');
      writes.push({ id, at: at.getTime() });
    },
    onError: (e) => errors.push(e),
  });
  return { l, writes, errors, advance: (ms: number) => (now += ms), now: () => now };
}

describe('statusAt thresholds (controlled clock)', () => {
  const W = SCREEN_LIMITS.onlineWindowMs;
  it.each([
    [W - 1, 'online'],
    [W, 'online'],
    [W + 1, 'offline'],
    [0, 'online'],
    [-5_000, 'online'], // a last-seen value ahead of the server clock is not "offline"
  ])('age %i ms is %s', (age, status) => {
    expect(statusAt(10_000_000 - age, 10_000_000)).toBe(status);
  });
  it('null is never', () => expect(statusAt(null, 1)).toBe('never'));
});

describe('ScreenLiveness', () => {
  it('parallel touches of one screen write the database once', async () => {
    const { l, writes } = make();
    await Promise.all(Array.from({ length: 20 }, () => l.touch('s1', 'o1', BEAT)));
    expect(writes).toHaveLength(1);
  });

  it('a failing write never throws, is reported, and is retried by the next touch', async () => {
    let fail = true;
    const { l, writes, errors, advance } = make({ failWrites: () => fail });
    await expect(l.touch('s1', 'o1', BEAT)).resolves.toBeUndefined();
    expect(errors).toHaveLength(1);
    expect(l.get('s1')).toBeDefined(); // memory stays the source of truth
    fail = false;
    advance(SCREEN_LIMITS.heartbeatIntervalMs);
    await l.touch('s1', 'o1', BEAT);
    expect(writes).toHaveLength(1);
  });

  it('a touch without a beat keeps the last mode and version', async () => {
    const { l, advance } = make();
    await l.touch('s1', 'o1', { ...BEAT, mode: 'alert' });
    advance(1_000);
    await l.touch('s1', 'o1', null);
    expect(l.get('s1')!.beat).toMatchObject({ mode: 'alert', v: '1.0.0' });
  });

  it('with 30 s heartbeats it writes once per flush interval (every 4th beat)', async () => {
    const { l, writes, advance } = make();
    const step = SCREEN_LIMITS.heartbeatIntervalMs;
    await l.touch('s1', 'o1', BEAT);
    for (let t = step; t < FLUSH_INTERVAL_MS; t += step) {
      advance(step);
      await l.touch('s1', 'o1', BEAT);
    }
    expect(writes).toHaveLength(1); // 30, 60, 90 s: skipped
    advance(step);
    await l.touch('s1', 'o1', BEAT); // 120 s since the write
    expect(writes).toHaveLength(2);
  });

  it('back from offline: the boundary is strictly more than the window', async () => {
    const { l, writes, advance } = make();
    await l.touch('s1', 'o1', BEAT);
    advance(SCREEN_LIMITS.onlineWindowMs);
    await l.touch('s1', 'o1', BEAT); // exactly 90 000 ms: still online, throttled
    expect(writes).toHaveLength(1);
    advance(SCREEN_LIMITS.onlineWindowMs + 1);
    await l.touch('s1', 'o1', BEAT); // 90 001 ms: was offline, written at once
    expect(writes).toHaveLength(2);
  });

  it('drop forgets the screen; flushAll writes only what is newer than the database', async () => {
    const { l, writes, advance } = make();
    await l.touch('s1', 'o1', BEAT);
    await l.touch('s2', 'o1', BEAT);
    advance(10_000);
    await l.touch('s1', 'o1', BEAT);
    l.drop('s2');
    expect(l.get('s2')).toBeUndefined();
    await l.flushAll();
    expect(writes.filter((w) => w.id === 's1')).toHaveLength(2);
    expect(writes.filter((w) => w.id === 's2')).toHaveLength(1);
    await l.flushAll();
    expect(writes).toHaveLength(3); // nothing new: idempotent
  });
});

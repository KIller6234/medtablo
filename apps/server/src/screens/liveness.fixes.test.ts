// Review fixes of task 2.5 for the in-memory liveness (kept apart from liveness.test.ts).
import { describe, expect, it } from 'vitest';
import { createLiveness, type Beat } from './liveness.js';

const BEAT: Beat = { v: '1.0.0', mode: 'schedule', client: 'browser' };

describe('liveness flush bookkeeping', () => {
  it('a failed write that overlaps a newer touch still makes the NEXT touch retry', async () => {
    let now = 1_000_000;
    let rejectFirst: (e: Error) => void = () => {};
    const writes: number[] = [];
    let calls = 0;
    const l = createLiveness({
      clock: () => now,
      write: (_id, _org, at) => {
        calls += 1;
        if (calls === 1) {
          return new Promise<void>((_ok, no) => {
            rejectFirst = no;
          });
        }
        writes.push(at.getTime());
        return Promise.resolve();
      },
      onError: () => {},
    });
    const first = l.touch('s1', 'o1', BEAT); // write in flight
    now += 1_000;
    await l.touch('s1', 'o1', BEAT); // replaces the entry while the first write is pending
    rejectFirst(new Error('db down'));
    await first;
    now += 1_000;
    await l.touch('s1', 'o1', BEAT);
    expect(writes).toEqual([now]);
  });

  it('a write that finds no row (screen deleted) forgets the screen instead of keeping it', async () => {
    let now = 1_000_000;
    const l = createLiveness({
      clock: () => now,
      write: async () => false,
      onError: () => {},
    });
    await l.touch('gone', 'o1', BEAT);
    expect(l.get('gone')).toBeUndefined();
    now += 1_000;
    await l.flushAll();
    expect(l.get('gone')).toBeUndefined();
  });
});

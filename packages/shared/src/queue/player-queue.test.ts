import { describe, expect, it } from 'vitest';
import { playerStateSchema } from '../schemas/player-state.js';
import { MAX_QUEUE_CALLS } from './normalize.js';
import { playerQueueSchema } from './player-queue.js';

describe('playerQueueSchema', () => {
  it('parses the block', () => {
    const b = {
      ok: true,
      updatedAt: '2026-01-01T00:00:00.000Z',
      calls: [{ ticket: 'A1', cabinet: '3' }],
    };
    expect(playerQueueSchema.parse(b)).toEqual(b);
  });
  it('a malformed queue block is dropped, never fails the state', () => {
    const base = {
      serverTime: 'x',
      organization: { name: 'n', subtitle: '', logoUrl: null },
      floor: null,
      look: { theme: 'blue', largeText: false },
      doctors: [],
    };
    const r = playerStateSchema.safeParse({ ...base, queue: { ok: 'yes', calls: 5 } });
    expect(r.success).toBe(true);
    expect(r.success && r.data.queue).toBeUndefined();
    expect(playerStateSchema.parse(base).queue).toBeUndefined();
  });
});

describe('more than MAX_QUEUE_CALLS (the server truncates; the client schema refuses)', () => {
  it('a block of 21 calls is rejected whole by the schema', () => {
    const calls = Array.from({ length: MAX_QUEUE_CALLS + 1 }, (_, i) => ({
      ticket: `A${i}`,
      cabinet: '1',
    }));
    expect(playerQueueSchema.safeParse({ ok: true, updatedAt: 'x', calls }).success).toBe(false);
    expect(
      playerQueueSchema.safeParse({ ok: true, updatedAt: 'x', calls: calls.slice(0, 20) }).success,
    ).toBe(true);
  });
});

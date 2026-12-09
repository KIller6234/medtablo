import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createExportGate, releaseOnClose } from './gate.js';

const gate = () => createExportGate({ maxConcurrent: 2, perMinute: 5 });

describe('export gate', () => {
  it('lets two run at once per user and tells when to retry', () => {
    const g = gate();
    const first = g.acquire('u1', 0);
    const second = g.acquire('u1', 1);
    expect(first.ok && second.ok).toBe(true);
    expect(g.acquire('u1', 2)).toEqual({ ok: false, retryAfterSec: 5 });
    expect(g.acquire('u2', 2).ok).toBe(true);
    if (first.ok) first.release();
    expect(g.acquire('u1', 3).ok).toBe(true);
  });

  it('releases once, however often it is called', () => {
    const g = gate();
    const a = g.acquire('u', 0);
    const b = g.acquire('u', 0);
    if (!a.ok || !b.ok) throw new Error('expected slots');
    a.release();
    a.release();
    a.release();
    expect(g.acquire('u', 0).ok).toBe(true);
    expect(g.acquire('u', 0).ok).toBe(false);
  });

  it('allows five starts a minute, then the window moves on', () => {
    const g = gate();
    for (let i = 0; i < 5; i++) {
      const s = g.acquire('u', i * 1000);
      if (s.ok) s.release();
    }
    expect(g.acquire('u', 5000)).toEqual({ ok: false, retryAfterSec: 55 });
    expect(g.acquire('u', 60_000).ok).toBe(true);
  });

  it('frees the slot when the stream ends, fails or is destroyed', async () => {
    for (const how of ['end', 'error', 'destroy'] as const) {
      const g = createExportGate({ maxConcurrent: 1, perMinute: 100 });
      const slot = g.acquire('u', 0);
      if (!slot.ok) throw new Error('expected a slot');
      const stream = releaseOnClose(
        new Readable({
          read() {
            if (how === 'end') this.push(null);
            if (how === 'error') this.destroy(new Error('x'));
          },
        }),
        slot.release,
      );
      stream.on('error', () => undefined);
      if (how === 'destroy') stream.destroy();
      else stream.resume();
      await new Promise((r) => stream.once('close', r));
      expect(g.acquire('u', 1).ok).toBe(true);
    }
  });
});

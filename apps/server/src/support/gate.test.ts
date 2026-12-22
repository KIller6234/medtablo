// ADR 0047: the cap on the uploads decoded at the same time.
import { describe, expect, it } from 'vitest';
import { gated, UploadGate } from './gate.js';

describe('UploadGate', () => {
  it('lets in as many as the cap and refuses the next with 503 and a wait time', () => {
    const gate = new UploadGate(2);
    gate.enter();
    gate.enter();
    expect(() => gate.enter()).toThrow(
      expect.objectContaining({ statusCode: 503, details: { retryAfterSec: 5 } }),
    );
  });

  it('gives a slot back once, even when released twice', () => {
    const gate = new UploadGate(1);
    const release = gate.enter();
    release();
    release();
    expect(gate.inUse).toBe(0);
    gate.enter();
    expect(gate.inUse).toBe(1);
  });

  it('gated() frees the slot after a failure and takes none when there is nothing to decode', async () => {
    const gate = new UploadGate(1);
    await expect(gated(gate, true, async () => Promise.reject(new Error('boom')))).rejects.toThrow(
      'boom',
    );
    expect(gate.inUse).toBe(0);
    gate.enter();
    await expect(gated(gate, false, async () => 'ok')).resolves.toBe('ok');
    await expect(gated(gate, true, async () => 'no')).rejects.toMatchObject({ statusCode: 503 });
  });
});

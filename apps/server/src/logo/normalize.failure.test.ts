// A decoder failure that is not the client's fault (timeout, memory): logged without bytes, answered 500 with its own code.
import { describe, expect, it, vi } from 'vitest';

vi.mock('sharp', () => {
  const fail = () => {
    throw new Error('Processing timed out');
  };
  const sharp = Object.assign(fail, {
    cache: () => undefined,
    concurrency: () => undefined,
    block: () => undefined,
    unblock: () => undefined,
  });
  return { default: sharp };
});

const { normalizeLogo } = await import('./normalize.js');
const { png } = await import('./fixtures.js');

describe('normalizeLogo: processing failure', () => {
  it('logs the error without the file and throws a 500 with a separate code', async () => {
    const log = { error: vi.fn() };
    const input = png(20, 20);
    await expect(normalizeLogo(input, { log })).rejects.toMatchObject({
      statusCode: 500,
      code: 'logo_processing_failed',
    });
    expect(log.error).toHaveBeenCalledTimes(1);
    const [obj] = log.error.mock.calls[0] as [Record<string, unknown>];
    expect(obj.inputBytes).toBe(input.length);
    expect(Object.values(obj).some((v) => Buffer.isBuffer(v))).toBe(false);
  });
});

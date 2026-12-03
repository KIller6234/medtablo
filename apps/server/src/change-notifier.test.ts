import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeNotifier } from './change-notifier.js';

const log = () => ({ warn: vi.fn() }) as unknown as Parameters<typeof makeNotifier>[1];
const tick = () => new Promise((r) => setTimeout(r, 10));
const unhandled: unknown[] = [];
const onUnhandled = (e: unknown) => void unhandled.push(e);
process.on('unhandledRejection', onUnhandled);
afterEach(() => (unhandled.length = 0));

describe('makeNotifier', () => {
  it('calls the notifier with the organization id; no notifier is a no-op', async () => {
    const fn = vi.fn();
    makeNotifier(fn, log(), 'x')('org1');
    makeNotifier(undefined, log(), 'x')('org1');
    await tick();
    expect(fn.mock.calls).toEqual([['org1']]);
  });

  it('a synchronous throw is logged, never thrown', async () => {
    const l = log();
    const notify = makeNotifier(
      () => {
        throw new Error('sync');
      },
      l,
      'settings',
    );
    expect(() => notify('o')).not.toThrow();
    await tick();
    expect(l.warn).toHaveBeenCalledTimes(1);
    expect(unhandled).toEqual([]);
  });

  it('a rejected promise is logged, no unhandled rejection', async () => {
    const l = log();
    makeNotifier(async () => Promise.reject(new Error('async')), l, 'settings')('o');
    await tick();
    expect(l.warn).toHaveBeenCalledTimes(1);
    expect(unhandled).toEqual([]);
  });
});

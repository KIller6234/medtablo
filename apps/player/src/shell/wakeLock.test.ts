import { describe, expect, it, vi } from 'vitest';
import { keepAwake } from './wakeLock.js';

const flush = () => new Promise((r) => setTimeout(r, 0));

function fakeLock() {
  const sentinels: { release: ReturnType<typeof vi.fn>; fire: () => void }[] = [];
  const request = vi.fn(async () => {
    let l: (() => void) | null = null;
    const s = {
      release: vi.fn(async () => undefined),
      addEventListener: (_: string, fn: () => void) => void (l = fn),
      fire: () => l?.(),
    };
    sentinels.push(s);
    return s;
  });
  return { request, sentinels };
}
const fakeDoc = () => {
  const d = new EventTarget() as EventTarget & { visibilityState: string };
  d.visibilityState = 'visible';
  return d;
};

describe('screen wake lock', () => {
  it('requests the screen lock once', async () => {
    const wl = fakeLock();
    const doc = fakeDoc();
    keepAwake({ wakeLock: wl } as never, doc as never);
    await flush();
    expect(wl.request).toHaveBeenCalledWith('screen');
    expect(wl.request).toHaveBeenCalledTimes(1);
  });
  it('re-acquires when the page becomes visible after the browser released it', async () => {
    const wl = fakeLock();
    const doc = fakeDoc();
    keepAwake({ wakeLock: wl } as never, doc as never);
    await flush();
    doc.visibilityState = 'hidden';
    wl.sentinels[0]!.fire(); // the browser releases it on hide
    await flush();
    expect(wl.request).toHaveBeenCalledTimes(1);
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(wl.request).toHaveBeenCalledTimes(2);
  });
  it('re-acquires after a release while visible', async () => {
    const wl = fakeLock();
    keepAwake({ wakeLock: wl } as never, fakeDoc() as never);
    await flush();
    wl.sentinels[0]!.fire();
    await flush();
    expect(wl.request).toHaveBeenCalledTimes(2);
  });
  it('skips silently when unsupported or denied (no retry storm)', async () => {
    keepAwake({} as never, fakeDoc() as never)();
    const request = vi.fn(async () => {
      throw new DOMException('no', 'NotAllowedError');
    });
    keepAwake({ wakeLock: { request } } as never, fakeDoc() as never);
    await flush();
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('stop releases the lock and stops listening', async () => {
    const wl = fakeLock();
    const doc = fakeDoc();
    const stop = keepAwake({ wakeLock: wl } as never, doc as never);
    await flush();
    stop();
    expect(wl.sentinels[0]!.release).toHaveBeenCalled();
    doc.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(wl.request).toHaveBeenCalledTimes(1);
  });
});

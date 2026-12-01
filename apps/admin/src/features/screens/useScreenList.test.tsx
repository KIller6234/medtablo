// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Screen } from '@medtablo/shared';
import { installApi, screenOf, type Api } from './testApi.js';
import { useOfflineAnnouncement } from './useOfflineAnnouncement.js';
import { useScreenList } from './useScreenList.js';

let api: Api;
const gets = () => api.calls.filter((c) => c.url === '/api/screens' && c.method === 'GET').length;
const setHidden = (hidden: boolean) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event('visibilitychange'));
};
const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));

beforeEach(() => {
  vi.useFakeTimers();
  api = installApi({ screens: [screenOf('a')] });
});
afterEach(() => {
  vi.useRealTimers();
  setHidden(false);
  vi.unstubAllGlobals();
});

describe('useScreenList polling', () => {
  it('refreshes every 20 s without a loading state', async () => {
    const { result } = renderHook(() => useScreenList());
    await flush();
    expect(gets()).toBe(1);
    expect(result.current.items).toHaveLength(1);
    for (let i = 2; i <= 3; i++) {
      await act(async () => void (await vi.advanceTimersByTimeAsync(20_000)));
      expect(gets()).toBe(i);
      expect(result.current.loading).toBe(false);
    }
  });

  it('pauses while the tab is hidden and refreshes at once when it is visible again', async () => {
    renderHook(() => useScreenList());
    await flush();
    setHidden(true);
    await act(async () => void (await vi.advanceTimersByTimeAsync(120_000)));
    expect(gets()).toBe(1);
    setHidden(false);
    await flush();
    expect(gets()).toBe(2);
    await act(async () => void (await vi.advanceTimersByTimeAsync(20_000)));
    expect(gets()).toBe(3);
  });

  it('stops on unmount', async () => {
    const { unmount } = renderHook(() => useScreenList());
    await flush();
    unmount();
    await vi.advanceTimersByTimeAsync(100_000);
    expect(gets()).toBe(1);
  });

  it('keeps the last data when a refresh fails and recovers on the next one', async () => {
    const { result } = renderHook(() => useScreenList());
    await flush();
    api.fail['GET /api/screens'] = () => new Response('{}', { status: 500 });
    await act(async () => void (await vi.advanceTimersByTimeAsync(20_000)));
    expect(result.current.error).not.toBeNull();
    expect(result.current.items).toHaveLength(1);
    delete api.fail['GET /api/screens'];
    await act(async () => void (await vi.advanceTimersByTimeAsync(20_000)));
    expect(result.current.error).toBeNull();
  });
});

describe('useOfflineAnnouncement', () => {
  const set = (...states: Array<[string, Screen['status']]>) =>
    states.map(([id, status]) => screenOf(id, { status, name: `N${id}` }));

  it('is silent on the first load and on refreshes that change nothing', () => {
    const { result, rerender } = renderHook(({ items }) => useOfflineAnnouncement(items), {
      initialProps: { items: set(['a', 'online'], ['b', 'offline']) },
    });
    expect(result.current).toBe('');
    rerender({ items: set(['a', 'online'], ['b', 'offline']) });
    expect(result.current).toBe('');
  });

  it('announces when a screen goes offline and when the set empties', () => {
    const { result, rerender } = renderHook(({ items }) => useOfflineAnnouncement(items), {
      initialProps: { items: set(['a', 'online'], ['b', 'online']) },
    });
    rerender({ items: set(['a', 'online'], ['b', 'offline']) });
    expect(result.current).toBe('Онлайн: 1 з 2. Немає зв’язку: Nb');
    const before = result.current;
    // another poll with the same offline set: the text object is the same, nothing to read again
    rerender({ items: set(['a', 'online'], ['b', 'offline']) });
    expect(result.current).toBe(before);
    rerender({ items: set(['a', 'online'], ['b', 'online']) });
    expect(result.current).toBe('Онлайн: 2 з 2');
  });
});

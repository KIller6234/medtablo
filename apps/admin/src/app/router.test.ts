// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { navigate, registerLeaveGuard, resolveTab, subRoute, useRoute } from './router.js';
import type { TabId } from './tabs.js';

const allowed: TabId[] = ['schedule', 'floors', 'audit'];

describe('resolveTab', () => {
  it('returns a known allowed tab', () => {
    expect(resolveTab('#/floors', allowed)).toBe('floors');
  });
  it('falls back to the first allowed tab for unknown or empty hash', () => {
    expect(resolveTab('#/nope', allowed)).toBe('schedule');
    expect(resolveTab('', allowed)).toBe('schedule');
    expect(resolveTab('#', allowed)).toBe('schedule');
  });
  it('falls back for a forbidden tab', () => {
    expect(resolveTab('#/users', allowed)).toBe('schedule');
  });
  it('ignores a query/extra path', () => {
    expect(resolveTab('#/audit?x=1', allowed)).toBe('audit');
  });
});

describe('useRoute', () => {
  afterEach(() => {
    window.location.hash = '';
  });

  it('rewrites a forbidden hash to the first allowed tab', () => {
    window.location.hash = '#/users';
    const { result } = renderHook(() => useRoute(allowed));
    expect(result.current).toBe('schedule');
    expect(window.location.hash).toBe('#/schedule');
  });

  it('follows hashchange and navigate()', async () => {
    window.location.hash = '#/schedule';
    const { result } = renderHook(() => useRoute(allowed));
    act(() => navigate('floors'));
    await waitFor(() => expect(result.current).toBe('floors'));
    act(() => {
      window.location.hash = '#/audit';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(result.current).toBe('audit');
  });
});

describe('subRoute', () => {
  it('returns the second segment, decoded', () => {
    expect(subRoute('#/languages/de')).toBe('de');
    expect(subRoute('#/languages/pt-BR?x=1')).toBe('pt-BR');
    expect(subRoute('#/languages/a%20b')).toBe('a b');
  });
  it('is empty without a sub-route or on bad escapes', () => {
    expect(subRoute('#/languages')).toBe('');
    expect(subRoute('')).toBe('');
    expect(subRoute('#/languages/%E0%A4%A')).toBe('');
  });
});

describe('sub-routes and the leave guard', () => {
  afterEach(() => {
    window.location.hash = '';
  });

  it('keeps a tab sub-route (#/languages/de) instead of rewriting it', () => {
    window.location.hash = '#/languages/de';
    renderHook(() => useRoute(['languages', 'schedule']));
    expect(window.location.hash).toBe('#/languages/de');
  });

  it('still rewrites a forbidden tab that has a sub-route', () => {
    window.location.hash = '#/users/x';
    renderHook(() => useRoute(['languages', 'schedule']));
    expect(window.location.hash).toBe('#/languages');
  });

  it('a guard that refuses keeps the route and the hash; subscribers never see the move', async () => {
    window.location.hash = '#/schedule';
    const { result } = renderHook(() => useRoute(['languages', 'schedule']));
    const seen: string[] = [];
    const off = registerLeaveGuard((next) => {
      seen.push(next);
      return false;
    });
    act(() => {
      window.location.hash = '#/languages';
    });
    await waitFor(() => expect(seen).toEqual(['#/languages']));
    await waitFor(() => expect(window.location.hash).toBe('#/schedule'));
    expect(result.current).toBe('schedule');
    off();
    act(() => {
      window.location.hash = '#/languages';
    });
    await waitFor(() => expect(result.current).toBe('languages'));
  });

  it('a refused Back does not rewrite history: the entry the user came from survives', async () => {
    window.location.hash = '#/schedule';
    const { result } = renderHook(() => useRoute(['languages', 'schedule']));
    act(() => {
      window.location.hash = '#/languages';
    });
    await waitFor(() => expect(result.current).toBe('languages'));
    let refuse = true;
    let proceed: (() => void) | undefined;
    const off = registerLeaveGuard((_next, go) => {
      proceed = go;
      return !refuse;
    });
    act(() => window.history.back());
    await waitFor(() => expect(proceed).toBeDefined());
    await waitFor(() => expect(window.location.hash).toBe('#/languages'));
    expect(result.current).toBe('languages');
    // The user agrees: the same Back goes through; Forward still leads to #/languages.
    refuse = true;
    act(() => proceed!());
    await waitFor(() => expect(result.current).toBe('schedule'));
    expect(window.location.hash).toBe('#/schedule');
    refuse = false;
    act(() => window.history.forward());
    await waitFor(() => expect(result.current).toBe('languages'));
    off();
  });

  it('a refused link (new entry) goes back to the committed one and proceed() goes forward', async () => {
    window.location.hash = '#/languages';
    await new Promise((r) => setTimeout(r, 20)); // its own hashchange first
    const { result } = renderHook(() => useRoute(['languages', 'schedule']));
    let proceed: (() => void) | undefined;
    const off = registerLeaveGuard((_n, go) => {
      proceed = go;
      return false;
    });
    act(() => {
      window.location.hash = '#/schedule';
    });
    await waitFor(() => expect(window.location.hash).toBe('#/languages'));
    expect(result.current).toBe('languages');
    // The undo's own hashchange fires first (in the app the confirm dialog sits in between).
    await new Promise((r) => setTimeout(r, 20));
    act(() => proceed!());
    await waitFor(() => expect(result.current).toBe('schedule'));
    off();
  });

  it('the invalid-hash fix replaces the entry and keeps history.state (no new entry)', async () => {
    window.location.hash = '#/schedule';
    await new Promise((r) => setTimeout(r, 20));
    window.history.replaceState({ ...(window.history.state ?? {}), keep: 1 }, '');
    window.location.hash = '#/nope';
    await new Promise((r) => setTimeout(r, 20));
    const before = window.history.length;
    const { result } = renderHook(() => useRoute(['languages', 'schedule']));
    await waitFor(() => expect(window.location.hash).toBe('#/languages'));
    expect(result.current).toBe('languages');
    expect(window.history.length).toBe(before);
  });

  it('a stuck undo flag is cleared after a second, so a later move is not swallowed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      window.location.hash = '#/languages';
      await new Promise((r) => setTimeout(r, 20));
      const { result } = renderHook(() => useRoute(['languages', 'schedule']));
      // Refuse once, but make the undo traversal a no-op (as if it never fired).
      const go = vi.spyOn(window.history, 'back').mockImplementation(() => undefined);
      const off = registerLeaveGuard(() => false);
      act(() => {
        window.location.hash = '#/schedule';
      });
      await waitFor(() => expect(go).toHaveBeenCalled());
      off();
      go.mockRestore();
      vi.advanceTimersByTime(1100);
      act(() => {
        window.location.hash = '#/languages/de';
      });
      await waitFor(() => expect(result.current).toBe('languages'));
      await waitFor(() => expect(window.location.hash).toBe('#/languages/de'));
    } finally {
      vi.useRealTimers();
    }
  });
});

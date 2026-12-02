// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { navigate, resolveTab, useRoute } from './router.js';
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

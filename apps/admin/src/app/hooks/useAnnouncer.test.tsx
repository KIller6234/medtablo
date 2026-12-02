// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAnnouncer } from './useAnnouncer.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('useAnnouncer', () => {
  it('shows the text on a later tick, not in the same one', () => {
    const { result } = renderHook(() => useAnnouncer());
    act(() => result.current.announce('Збережено'));
    expect(result.current.message).toBe('');
    act(() => void vi.advanceTimersByTime(100));
    expect(result.current.message).toBe('Збережено');
  });

  it('announcing the same text again clears the region first, so it is read again', () => {
    const { result } = renderHook(() => useAnnouncer());
    act(() => result.current.announce('Порядок змінено'));
    act(() => void vi.advanceTimersByTime(100));
    expect(result.current.message).toBe('Порядок змінено');
    act(() => result.current.announce('Порядок змінено'));
    expect(result.current.message).toBe(''); // reset: a changed region is what gets announced
    act(() => void vi.advanceTimersByTime(100));
    expect(result.current.message).toBe('Порядок змінено');
  });

  it('a newer message replaces a pending one; empty text only clears', () => {
    const { result } = renderHook(() => useAnnouncer());
    act(() => result.current.announce('a'));
    act(() => result.current.announce('b'));
    act(() => void vi.advanceTimersByTime(100));
    expect(result.current.message).toBe('b');
    act(() => result.current.announce(''));
    act(() => void vi.advanceTimersByTime(100));
    expect(result.current.message).toBe('');
  });
});

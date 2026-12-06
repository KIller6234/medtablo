// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FullscreenControl, IDLE_MS } from './Fullscreen.js';

let fsEl: Element | null = null;
const request = vi.fn(async () => undefined);

function setFull(on: boolean) {
  fsEl = on ? document.documentElement : null;
  act(() => void document.dispatchEvent(new Event('fullscreenchange')));
}
function api(enabled: boolean) {
  Object.defineProperty(document, 'fullscreenEnabled', { value: enabled, configurable: true });
  Object.defineProperty(document, 'fullscreenElement', { get: () => fsEl, configurable: true });
  document.documentElement.requestFullscreen = request;
}
const realUa = navigator.userAgent;
const ua = (v: string) =>
  Object.defineProperty(navigator, 'userAgent', { value: v, configurable: true });

beforeEach(() => {
  vi.useFakeTimers();
  fsEl = null;
  request.mockClear();
  api(true);
  ua('Mozilla/5.0 Chrome/120');
  window.history.replaceState({}, '', '/');
});
afterEach(() => {
  ua(realUa);
  cleanup();
  vi.useRealTimers();
});

describe('fullscreen control', () => {
  it('shows a button and the F11 hint; the button asks for fullscreen', () => {
    render(<FullscreenControl />);
    const b = screen.getByRole('button', { name: 'На весь екран' });
    expect(screen.getByText('F11 — повний екран')).toBeTruthy();
    fireEvent.click(b);
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('hides in fullscreen and returns on exit (fullscreenchange)', () => {
    render(<FullscreenControl />);
    setFull(true);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText(/F11/)).toBeNull();
    setFull(false);
    expect(screen.getByRole('button')).toBeTruthy();
  });
  it('hides after 10 s without mouse movement and returns on movement', () => {
    render(<FullscreenControl />);
    act(() => void vi.advanceTimersByTime(IDLE_MS - 1));
    expect(screen.getByRole('button')).toBeTruthy();
    act(() => void vi.advanceTimersByTime(1));
    expect(screen.queryByRole('button')).toBeNull();
    act(() => void window.dispatchEvent(new Event('pointermove')));
    expect(screen.getByRole('button')).toBeTruthy();
    act(() => void vi.advanceTimersByTime(IDLE_MS));
    expect(screen.queryByRole('button')).toBeNull();
  });
  it('a focused button does not vanish under the keyboard user', () => {
    render(<FullscreenControl />);
    screen.getByRole('button').focus();
    act(() => void vi.advanceTimersByTime(IDLE_MS * 3));
    expect(screen.getByRole('button')).toBeTruthy();
  });
  it('a touch brings it back', () => {
    render(<FullscreenControl />);
    act(() => void vi.advanceTimersByTime(IDLE_MS));
    act(() => void window.dispatchEvent(new Event('pointerdown')));
    expect(screen.getByRole('button')).toBeTruthy();
  });
  it('a key press brings it back', () => {
    render(<FullscreenControl />);
    act(() => void vi.advanceTimersByTime(IDLE_MS));
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' })));
    expect(screen.getByRole('button')).toBeTruthy();
  });
  it('is not shown when the Fullscreen API is unsupported or disabled', () => {
    api(false);
    render(<FullscreenControl />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText(/F11/)).toBeNull();
  });
  it('is not shown in the Android app (user agent marker or ?client=android)', () => {
    ua('Mozilla/5.0 (Linux; Android 9) MedTabloTV/1');
    const a = render(<FullscreenControl />);
    expect(screen.queryByRole('button')).toBeNull();
    a.unmount();
    ua('Mozilla/5.0 Chrome/120');
    window.history.replaceState({}, '', '/?client=android');
    render(<FullscreenControl />);
    expect(screen.queryByRole('button')).toBeNull();
  });
  it('compact mode drops the hint text, keeps the button', () => {
    render(<FullscreenControl compact />);
    expect(screen.getByRole('button')).toBeTruthy();
    expect(screen.queryByText(/F11/)).toBeNull();
  });
});

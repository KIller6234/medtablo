// @vitest-environment jsdom
import { PREVIEW_TEMPLATES } from '@medtablo/shared';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PreviewApp } from './PreviewApp.js';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-23T08:30:00Z'));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('PreviewApp', () => {
  it('shows the banner as a status and the demo medical board, without any network or storage', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const open = vi.fn();
    vi.stubGlobal('indexedDB', { open });
    render(<PreviewApp params={{ template: 'medical', theme: 'green', lang: 'uk' }} />);
    expect(screen.queryByRole('status')).toBeNull();
    const banner = document.querySelector('.preview-banner');
    expect(banner?.textContent).toBe('ПЕРЕГЛЯД — демо-дані, не ваш розклад');
    expect(banner?.getAttribute('lang')).toBe('uk');
    // In the bottom strip (never over the header), and first in the reading order of the page.
    expect(banner?.parentElement?.classList.contains('strip')).toBe(true);
    expect(document.querySelector('.stage')?.firstElementChild?.classList.contains('strip')).toBe(
      true,
    );
    expect(document.title).toBe('ПЕРЕГЛЯД: Лікарі (МедТабло) — МедТабло');
    expect(document.querySelector('[data-theme="green"]')).not.toBeNull();
    expect(screen.getByText('Дитяча поліклініка')).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });

  it('English banner for lang=en', () => {
    render(<PreviewApp params={{ template: 'medical', theme: 'blue', lang: 'en' }} />);
    const banner = document.querySelector('.preview-banner');
    expect(banner?.textContent).toBe('PREVIEW — demo data, not your schedule');
    expect(banner?.getAttribute('lang')).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    // The tab title does not follow the language rotation.
    expect(document.title).toBe('ПЕРЕГЛЯД: Лікарі (МедТабло) — МедТабло');
  });

  it.each(PREVIEW_TEMPLATES.filter((t) => t !== 'medical'))(
    '%s: the lazy sector board is mounted from the demo state',
    async (template) => {
      vi.useRealTimers();
      render(<PreviewApp params={{ template, theme: 'blue', lang: 'uk' }} />);
      // The loading note (`.boot`) is replaced by the board of the chunk.
      await vi.waitFor(() => expect(document.querySelector('.boot')).toBeNull(), { timeout: 5000 });
      expect(document.querySelector('.stage .strip .preview-banner')).not.toBeNull();
    },
  );
});

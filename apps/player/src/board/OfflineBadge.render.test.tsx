// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { I18nProvider, makeI18n } from '../i18n.js';
import { OfflineBadge, hhmm } from './OfflineBadge.js';

afterEach(cleanup);
// Clinic time (Europe/Kyiv, UTC+2 in January) whatever the zone of the machine running the test.
const at = (h: number, m: number) => Date.UTC(2026, 0, 7, h - 2, m, 30);
const mount = (since: number | null, code = 'uk') =>
  render(
    <I18nProvider value={makeI18n(code)}>
      <OfflineBadge since={since} />
    </I18nProvider>,
  );

describe('hhmm', () => {
  it('is 24-hour clinic (Europe/Kyiv) time with leading zeros', () => {
    expect(hhmm(at(7, 5))).toBe('07:05');
    expect(hhmm(at(23, 59))).toBe('23:59');
    expect(hhmm(at(0, 0))).toBe('00:00');
  });
});

describe('OfflineBadge', () => {
  it('says "Офлайн з HH:MM" in the board language', () => {
    mount(at(9, 41));
    expect(screen.getByText('Офлайн з 09:41')).toBeTruthy();
    cleanup();
    mount(at(9, 41), 'en');
    expect(screen.getByText('Offline since 09:41')).toBeTruthy();
  });

  it('is a polite live region that is always in the page, empty and invisible when online', () => {
    const { container, rerender } = mount(null);
    const region = container.querySelector('[aria-live="polite"]')!;
    expect(region).toBeTruthy();
    expect(region.getAttribute('role')).toBe('status');
    expect(region.textContent).toBe('');
    rerender(
      <I18nProvider value={makeI18n('uk')}>
        <OfflineBadge since={at(10, 0)} />
      </I18nProvider>,
    );
    expect(container.querySelector('[aria-live="polite"]')).toBe(region);
    expect(region.textContent).toBe('Офлайн з 10:00');
  });
});

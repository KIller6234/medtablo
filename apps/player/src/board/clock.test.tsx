// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, makeI18n } from '../i18n.js';
import { Clock } from './Clock.js';
import { dateText, dayIndex, timeText } from './schedule.js';
import { kyivOffsetMinutes } from './kyivZone.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Kyiv offset rules (EET/EEST, switch at 01:00 UTC on the last Sunday)', () => {
  it('winter +120, summer +180, exact switch instants', () => {
    expect(kyivOffsetMinutes(Date.parse('2026-01-15T12:00:00Z'))).toBe(120);
    expect(kyivOffsetMinutes(Date.parse('2026-07-15T12:00:00Z'))).toBe(180);
    // 2026: DST starts Sun 29 Mar, ends Sun 25 Oct
    expect(kyivOffsetMinutes(Date.parse('2026-03-29T00:59:59Z'))).toBe(120);
    expect(kyivOffsetMinutes(Date.parse('2026-03-29T01:00:00Z'))).toBe(180);
    expect(kyivOffsetMinutes(Date.parse('2026-10-25T00:59:59Z'))).toBe(180);
    expect(kyivOffsetMinutes(Date.parse('2026-10-25T01:00:00Z'))).toBe(120);
  });
});

describe('old WebView: Intl rejects Europe/Kyiv (only knows Europe/Kiev) or has no zone data', () => {
  function breakZone(reject: (tz: string) => boolean) {
    const Real = Intl.DateTimeFormat;
    vi.stubGlobal('Intl', {
      ...Intl,
      DateTimeFormat: function (l?: string | string[], o?: Intl.DateTimeFormatOptions) {
        if (o?.timeZone && reject(o.timeZone)) throw new RangeError('Invalid time zone');
        return new Real(l, o);
      },
    });
  }
  it('Kyiv time still right when only the alias Europe/Kiev exists, or no zone but UTC', () => {
    // Summer: 2026-07-15 21:30 UTC is 00:30 Wednesday in Kyiv.
    const d = new Date('2026-07-15T21:30:00Z');
    breakZone((tz) => tz === 'Europe/Kyiv');
    expect(timeText(d)).toBe('00:30');
    expect(dayIndex(d)).toBe(3);
    expect(dateText(d)).toMatch(/16 липня/);
    breakZone((tz) => tz !== 'UTC');
    expect(timeText(d)).toBe('00:30');
    expect(dayIndex(d)).toBe(3);
    expect(dateText(d)).toMatch(/16 липня/);
  });
});

describe('Clock', () => {
  it('shows the instant it is given in Kyiv time and moves with it', () => {
    vi.useFakeTimers();
    let ms = Date.parse('2026-03-28T22:59:58Z'); // 00:59:58 Sunday 29 March in Kyiv (+2)
    const now = () => new Date(ms);
    render(
      <I18nProvider value={makeI18n('en')}>
        <Clock now={now} />
      </I18nProvider>,
    );
    expect(screen.getByText('00:59')).toBeTruthy();
    expect(screen.getByText(/Sunday/)).toBeTruthy();
    ms = Date.parse('2026-03-29T01:00:05Z'); // DST started: 04:00 EEST
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByText('04:00')).toBeTruthy();
  });
});

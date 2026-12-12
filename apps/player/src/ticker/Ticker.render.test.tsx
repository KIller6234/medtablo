// @vitest-environment jsdom
import type { PlayerTicker } from '@medtablo/shared';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, makeI18n } from '../i18n.js';
import { Board } from '../board/Board.js';
import { Ticker, tickerSegments, useTickerActive } from './Ticker.js';

afterEach(cleanup);
const t: PlayerTicker = { speed: 'normal', texts: { uk: 'Прийом без черги', en: 'Walk-in' } };
const mount = (ticker: PlayerTicker, langs = ['uk', 'en'], code = 'uk') =>
  render(
    <I18nProvider value={makeI18n(code)}>
      <Ticker ticker={ticker} langs={langs} />
    </I18nProvider>,
  );

describe('tickerSegments', () => {
  it('follows the rotation order, falls back to Ukrainian, drops repeats and blanks', () => {
    expect(tickerSegments(t, ['uk', 'en'])).toEqual([
      { lang: 'uk', text: 'Прийом без черги' },
      { lang: 'en', text: 'Walk-in' },
    ]);
    expect(tickerSegments(t, ['uk', 'de'])).toEqual([{ lang: 'uk', text: 'Прийом без черги' }]);
    expect(tickerSegments({ speed: 'fast', texts: { en: 'Only' } }, ['uk', 'en'])).toEqual([
      { lang: 'en', text: 'Only' },
    ]);
    expect(tickerSegments({ speed: 'fast', texts: { uk: '  ' } }, ['uk'])).toEqual([]);
  });
});

describe('Ticker', () => {
  it('renders every segment as plain text with its language, in a labelled marquee region', () => {
    const { container } = mount({ speed: 'slow', texts: { uk: '<b>x</b>', en: 'Walk-in' } });
    const root = container.querySelector('.ticker')!;
    expect(root.getAttribute('role')).toBe('marquee');
    expect(root.getAttribute('aria-live')).toBe('off');
    expect(root.querySelector('b')).toBeNull();
    const segs = [...root.querySelectorAll('.ticker-run .ticker-seg')];
    expect(segs.map((s) => s.textContent)).toEqual(['<b>x</b>', 'Walk-in']);
    expect(segs[1]!.getAttribute('lang')).toBe('en');
    expect(root.getAttribute('data-speed')).toBe('slow');
  });
  it('has a static line in the language of the page for reduced motion', () => {
    const { container } = mount(t, ['uk', 'en'], 'en');
    expect(container.querySelector('.ticker-still')!.textContent).toBe('Walk-in');
    const uk = mount(t, ['uk', 'en'], 'de');
    expect(uk.container.querySelector('.ticker-still')!.textContent).toBe('Прийом без черги');
  });
  it('sets a positive duration without a layout engine', () => {
    const { container } = mount(t);
    const dur = (container.querySelector('.ticker') as HTMLElement).style.getPropertyValue(
      '--ticker-dur',
    );
    expect(parseFloat(dur)).toBeGreaterThan(5);
  });
  it('renders nothing for an empty result', () => {
    const { container } = mount({ speed: 'fast', texts: { uk: '' } });
    expect(container.querySelector('.ticker')).toBeNull();
  });
});

describe('Board with the ticker', () => {
  const state = {
    serverTime: '2026-01-05T10:00:00.000Z',
    organization: { name: 'К', subtitle: '', logoUrl: null },
    floor: { number: 1, name: '' },
    look: { theme: 'blue' as const, largeText: false },
    doctors: [],
    languages: [],
    langRotation: { langs: ['uk'], seconds: 15 },
  };
  it('reserves the row only when there is a ticker', () => {
    const a = render(<Board state={{ ...state, ticker: t }} />);
    expect(a.container.querySelector('.board.has-ticker .ticker')).not.toBeNull();
    cleanup();
    const b = render(<Board state={state} />);
    expect(b.container.querySelector('.ticker')).toBeNull();
    expect(b.container.querySelector('.has-ticker')).toBeNull();
  });
  it('an expired period shows no line and reserves no row (offline cache of an old state)', () => {
    const now = () => new Date('2026-01-15T10:00:00.000Z');
    const expired = { ...t, to: '2026-01-15T10:00:00.000Z' };
    const a = render(<Board state={{ ...state, ticker: expired }} now={now} />);
    expect(a.container.querySelector('.ticker')).toBeNull();
    expect(a.container.querySelector('.has-ticker')).toBeNull();
    cleanup();
    const live = { ...t, to: '2026-01-15T10:00:01.000Z' };
    const b = render(<Board state={{ ...state, ticker: live }} now={now} />);
    expect(b.container.querySelector('.has-ticker .ticker')).not.toBeNull();
  });
});

describe('useTickerActive', () => {
  const MIN = 60_000;
  const start = Date.UTC(2026, 0, 15, 10, 0);
  const win = (from?: number, to?: number): PlayerTicker => ({
    ...t,
    ...(from !== undefined ? { from: new Date(from).toISOString() } : {}),
    ...(to !== undefined ? { to: new Date(to).toISOString() } : {}),
  });
  function Probe({ ticker, clock }: { ticker: PlayerTicker | undefined; clock: () => Date }) {
    return <p data-testid="p">{String(useTickerActive(ticker, clock))}</p>;
  }
  const text = (c: HTMLElement) => c.querySelector('[data-testid=p]')!.textContent;

  it('no period = on; no ticker = off; start is inclusive, end is exclusive', () => {
    const at = (ms: number) => () => new Date(ms);
    expect(text(render(<Probe ticker={t} clock={at(start)} />).container)).toBe('true');
    expect(text(render(<Probe ticker={undefined} clock={at(start)} />).container)).toBe('false');
    expect(text(render(<Probe ticker={win(start)} clock={at(start)} />).container)).toBe('true');
    expect(text(render(<Probe ticker={win(start + 1)} clock={at(start)} />).container)).toBe(
      'false',
    );
    expect(text(render(<Probe ticker={win(undefined, start)} clock={at(start)} />).container)).toBe(
      'false',
    );
    expect(
      text(render(<Probe ticker={win(undefined, start + 1)} clock={at(start)} />).container),
    ).toBe('true');
  });

  it('starts and stops by itself when the clock crosses the minute, no new state', () => {
    vi.useFakeTimers();
    try {
      let now = start;
      const clock = () => new Date(now);
      const { container } = render(
        <Probe ticker={win(start + MIN, start + 2 * MIN)} clock={clock} />,
      );
      expect(text(container)).toBe('false');
      now = start + MIN;
      act(() => void vi.advanceTimersByTime(5_000));
      expect(text(container)).toBe('true');
      now = start + 2 * MIN;
      act(() => void vi.advanceTimersByTime(5_000));
      expect(text(container)).toBe('false');
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses the corrected clock it is given (a wrong device clock does not matter)', () => {
    const wrongDevice = start - 3_600_000;
    const corrected = () => new Date(wrongDevice + 3_600_000);
    expect(
      text(render(<Probe ticker={win(start, start + MIN)} clock={corrected} />).container),
    ).toBe('true');
  });
});

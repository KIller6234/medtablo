// @vitest-environment jsdom
import type { PlayerAlert } from '@medtablo/shared';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebAudio } from './audio.js';
import { SIREN_REPEAT_MS } from './siren.js';
import { useSiren } from './useSiren.js';
import { SoundMark } from './SoundMark.js';
import { I18nProvider, makeI18n } from '../i18n.js';

const alert = (over: Partial<PlayerAlert> = {}): PlayerAlert => ({
  level: 'yellow',
  since: '2026-01-05T10:00:00.000Z',
  source: 'api',
  data: true,
  oblast: 10,
  map: null,
  clearedAt: null,
  siren: true,
  sirenSeconds: 30,
  showMap: true,
  ...over,
});
const none = alert({ level: 'none', since: null });

function fakeAudio(locked = true) {
  let isLocked = locked;
  const subs = new Set<() => void>();
  const a = {
    play: vi.fn(),
    stop: vi.fn(),
    chime: vi.fn(),
    close: vi.fn(),
    locked: () => isLocked,
    unlock: vi.fn(() => {
      isLocked = false;
      subs.forEach((f) => f());
    }),
    onChange: (f: () => void) => (subs.add(f), () => subs.delete(f)),
  };
  return a as typeof a & WebAudio;
}

function Probe({
  alert,
  live,
  audio,
}: {
  alert: PlayerAlert | undefined;
  live: boolean;
  audio: WebAudio;
}) {
  const { locked } = useSiren(alert, live, () => audio);
  return (
    <I18nProvider value={makeI18n('uk')}>
      <p data-testid="locked">{String(locked)}</p>
      {locked && alert?.siren ? <SoundMark /> : null}
    </I18nProvider>
  );
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useSiren', () => {
  it('plays for the length in the alert block (sirenSeconds), repeats with it', () => {
    const audio = fakeAudio(false);
    const { rerender } = render(<Probe alert={none} live audio={audio} />);
    rerender(<Probe alert={alert({ sirenSeconds: 45 })} live audio={audio} />);
    expect(audio.play).toHaveBeenLastCalledWith(45_000);
    act(() => void vi.advanceTimersByTime(60_000));
    expect(audio.play).toHaveBeenCalledTimes(2);
    expect(audio.play).toHaveBeenLastCalledWith(45_000);
    // the organization changes the length mid-alert: the next repeat uses it, nothing is cut
    rerender(<Probe alert={alert({ sirenSeconds: 15 })} live audio={audio} />);
    expect(audio.play).toHaveBeenCalledTimes(2);
    act(() => void vi.advanceTimersByTime(60_000));
    expect(audio.play).toHaveBeenLastCalledWith(15_000);
  });

  it('a live start sounds; the repeat comes every 60 s; the end stops it', () => {
    const audio = fakeAudio(false);
    const { rerender } = render(<Probe alert={none} live audio={audio} />);
    rerender(<Probe alert={alert()} live audio={audio} />);
    expect(audio.play).toHaveBeenCalledTimes(1);
    act(() => void vi.advanceTimersByTime(SIREN_REPEAT_MS));
    expect(audio.play).toHaveBeenCalledTimes(2);
    rerender(<Probe alert={alert({ level: 'none', clearedAt: 'x' })} live audio={audio} />);
    expect(audio.stop).toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(SIREN_REPEAT_MS * 3));
    expect(audio.play).toHaveBeenCalledTimes(2);
  });

  it('never from a cached state, and not when the page opens in the middle of an alert', () => {
    const audio = fakeAudio(false);
    const { rerender } = render(<Probe alert={alert()} live={false} audio={audio} />);
    rerender(<Probe alert={alert({ level: 'red' })} live={false} audio={audio} />);
    expect(audio.play).not.toHaveBeenCalled();
    // The first live state is the baseline, not a start.
    rerender(<Probe alert={alert({ level: 'red' })} live audio={audio} />);
    expect(audio.play).not.toHaveBeenCalled();
  });

  it('a start with the siren setting off is silent', () => {
    const audio = fakeAudio(false);
    const { rerender } = render(<Probe alert={none} live audio={audio} />);
    rerender(<Probe alert={alert({ siren: false })} live audio={audio} />);
    expect(audio.play).not.toHaveBeenCalled();
  });

  it('yellow -> red sounds once more', () => {
    const audio = fakeAudio(false);
    const { rerender } = render(<Probe alert={none} live audio={audio} />);
    rerender(<Probe alert={alert()} live audio={audio} />);
    rerender(<Probe alert={alert({ level: 'red' })} live audio={audio} />);
    expect(audio.play).toHaveBeenCalledTimes(2);
  });

  it('an abrupt end (server restart) and the same alert coming back is silent', () => {
    const audio = fakeAudio(false);
    const { rerender } = render(<Probe alert={none} live audio={audio} />);
    rerender(<Probe alert={alert()} live audio={audio} />);
    audio.play.mockClear();
    rerender(<Probe alert={none} live audio={audio} />); // clearedAt unchanged (null): abrupt
    act(() => void vi.advanceTimersByTime(8_000));
    rerender(<Probe alert={alert({ since: '2026-01-05T10:05:00.000Z' })} live audio={audio} />);
    expect(audio.play).not.toHaveBeenCalled();
  });

  it('unmount stops the siren, closes the audio, removes listeners and leaves no timer', () => {
    const audio = fakeAudio(false);
    const { rerender, unmount } = render(<Probe alert={none} live audio={audio} />);
    rerender(<Probe alert={alert()} live audio={audio} />);
    unmount();
    expect(audio.stop).toHaveBeenCalled();
    expect(audio.close).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    window.dispatchEvent(new Event('click'));
    expect(audio.unlock).not.toHaveBeenCalled();
  });
});

describe('sound-locked mark (8.2)', () => {
  it('shows while the audio is locked and the siren is on; the first click unlocks and hides it', () => {
    const audio = fakeAudio(true);
    render(<Probe alert={alert({ level: 'none', since: null })} live audio={audio} />);
    expect(screen.getByText('Натисніть будь-де, щоб увімкнути звук')).toBeTruthy();
    expect(screen.getByRole('status').getAttribute('aria-live')).toBe('polite');
    act(() => void window.dispatchEvent(new Event('pointerdown')));
    expect(audio.unlock).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Натисніть будь-де/)).toBeNull();
  });

  it('the gesture listeners are removed once unlocked', () => {
    const audio = fakeAudio(true);
    render(<Probe alert={alert()} live audio={audio} />);
    act(() => void window.dispatchEvent(new Event('click')));
    act(() => void window.dispatchEvent(new Event('click')));
    act(() => void window.dispatchEvent(new Event('keydown')));
    expect(audio.unlock).toHaveBeenCalledTimes(1);
  });

  it.each(['click', 'keydown', 'touchstart'])('also unlocks on %s', (ev) => {
    const audio = fakeAudio(true);
    render(<Probe alert={alert()} live audio={audio} />);
    act(() => void window.dispatchEvent(new Event(ev)));
    expect(screen.queryByText(/Натисніть будь-де/)).toBeNull();
  });

  it('is not shown when the siren is off in the settings, or when the audio already runs', () => {
    render(<Probe alert={alert({ siren: false })} live audio={fakeAudio(true)} />);
    expect(screen.queryByText(/Натисніть будь-де/)).toBeNull();
    cleanup();
    render(<Probe alert={alert()} live audio={fakeAudio(false)} />);
    expect(screen.queryByText(/Натисніть будь-де/)).toBeNull();
  });

  it('with no audio at all (no AudioContext) there is no mark and no crash', () => {
    function NoAudio() {
      const { locked } = useSiren(alert(), true, () => null);
      return <p>{String(locked)}</p>;
    }
    render(<NoAudio />);
    expect(screen.getByText('false')).toBeTruthy();
  });
});

describe('end of an alert', () => {
  it('chimes at a live "all clear", never from a cache', () => {
    const audio = fakeAudio(false);
    const cleared = alert({ level: 'none', clearedAt: new Date(Date.now()).toISOString() });
    const { rerender } = render(<Probe alert={none} live audio={audio} />);
    rerender(<Probe alert={alert()} live audio={audio} />);
    rerender(<Probe alert={cleared} live={false} audio={audio} />);
    expect(audio.chime).not.toHaveBeenCalled();
    rerender(<Probe alert={cleared} live audio={audio} />);
    expect(audio.chime).toHaveBeenCalledTimes(1);
  });

  it('an expired alert (block gone) stops the siren without a chime; it sounds again when back', () => {
    const audio = fakeAudio(false);
    const { rerender } = render(<Probe alert={none} live audio={audio} />);
    rerender(<Probe alert={alert()} live audio={audio} />);
    audio.play.mockClear();
    audio.stop.mockClear();
    rerender(<Probe alert={undefined} live audio={audio} />);
    expect(audio.stop).toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(10 * SIREN_REPEAT_MS));
    expect(audio.play).not.toHaveBeenCalled();
    expect(audio.chime).not.toHaveBeenCalled();
    rerender(<Probe alert={alert()} live audio={audio} />);
    expect(audio.play).toHaveBeenCalledTimes(1);
  });
});

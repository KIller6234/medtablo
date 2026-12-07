import type { PlayerAlert } from '@medtablo/shared';
import { describe, expect, it, vi } from 'vitest';
import type { AlertTransition } from '../alert/transition.js';
import { REPLAY_WINDOW_MS, SIREN_MS, SIREN_REPEAT_MS, createSiren, sirenMs } from './siren.js';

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
const tr = (kind: AlertTransition['kind'], to: PlayerAlert, abrupt = false): AlertTransition => ({
  kind,
  from: kind === 'start' ? none : alert(),
  to,
  abrupt,
});

function make(clock = { t: 1_000_000 }) {
  const audio = { play: vi.fn(), stop: vi.fn(), chime: vi.fn() };
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  const siren = createSiren({
    audio,
    now: () => clock.t,
    setTimer: (fn, ms) => {
      const t = { fn, ms, live: true };
      timers.push(t);
      return () => (t.live = false);
    },
  });
  const tick = () => {
    const t = timers.filter((x) => x.live).pop();
    if (t) {
      t.live = false;
      t.fn();
    }
  };
  const live = () => timers.filter((x) => x.live).length;
  return { siren, audio, clock, tick, live };
}

describe('siren scheduling', () => {
  it('sounds at a start, then every 60 s while the alert lasts', () => {
    const { siren, audio, tick } = make();
    siren.handle(tr('start', alert()));
    expect(audio.play).toHaveBeenCalledTimes(1);
    expect(audio.play).toHaveBeenCalledWith(SIREN_MS);
    tick();
    tick();
    expect(audio.play).toHaveBeenCalledTimes(3);
  });

  it('the length follows the setting: 30 s by default, 10 and 60 at the edges, repeats keep it', () => {
    for (const seconds of [10, 30, 45, 60]) {
      const { siren, audio, tick } = make();
      siren.handle(tr('start', alert({ sirenSeconds: seconds })));
      expect(audio.play).toHaveBeenLastCalledWith(seconds * 1000);
      tick();
      expect(audio.play).toHaveBeenCalledTimes(2);
      expect(audio.play).toHaveBeenLastCalledWith(seconds * 1000);
    }
    expect(SIREN_MS).toBe(30_000);
  });

  it('an out-of-range or missing length falls back to 30 s (never a silent or endless siren)', () => {
    for (const bad of [0, 5, 9, 61, 600, 12.5, Number.NaN]) {
      const { siren, audio } = make();
      siren.handle(tr('start', alert({ sirenSeconds: bad })));
      expect(audio.play, String(bad)).toHaveBeenCalledWith(30_000);
    }
    expect(sirenMs(undefined)).toBe(30_000);
    expect(sirenMs(10)).toBe(10_000);
    expect(sirenMs(60)).toBe(60_000);
  });

  it('a changed length applies to the NEXT repeat and never cuts the running sound', () => {
    const { siren, audio, tick } = make();
    siren.handle(tr('start', alert({ sirenSeconds: 20 })));
    siren.sync(true, true, 50);
    expect(audio.play).toHaveBeenCalledTimes(1);
    expect(audio.stop).not.toHaveBeenCalled();
    tick();
    expect(audio.play).toHaveBeenLastCalledWith(50_000);
  });

  it('the siren still stops when the alert ends or the flag is turned off, whatever the length', () => {
    const { siren, audio, live } = make();
    siren.handle(tr('start', alert({ sirenSeconds: 60 })));
    siren.sync(true, false, 60);
    expect(audio.stop).toHaveBeenCalled();
    expect(live()).toBe(0);
  });

  it('the repeat delay is 60 s', () => {
    const t: number[] = [];
    const siren = createSiren({
      audio: { play: vi.fn(), stop: vi.fn(), chime: vi.fn() },
      setTimer: (_f, ms) => (t.push(ms), () => undefined),
    });
    siren.handle(tr('start', alert()));
    expect(t).toEqual([SIREN_REPEAT_MS]);
  });

  it('stops at the end: no repeat, the sound is cut', () => {
    const { siren, audio, live } = make();
    siren.handle(tr('start', alert()));
    siren.handle(tr('end', none));
    expect(audio.stop).toHaveBeenCalled();
    expect(live()).toBe(0);
  });

  it('yellow -> red sounds again once and restarts the 60 s schedule (no double timer)', () => {
    const { siren, audio, live } = make();
    siren.handle(tr('start', alert()));
    siren.handle(tr('escalate', alert({ level: 'red' })));
    expect(audio.play).toHaveBeenCalledTimes(2);
    expect(live()).toBe(1);
  });

  it('is silent when the organization turned the siren off, for start and escalate', () => {
    const { siren, audio, live } = make();
    siren.handle(tr('start', alert({ siren: false })));
    siren.handle(tr('escalate', alert({ level: 'red', siren: false })));
    expect(audio.play).not.toHaveBeenCalled();
    expect(live()).toBe(0);
  });

  it('turning the siren off in the middle of an alert silences the repeats', () => {
    const { siren, audio, live } = make();
    siren.handle(tr('start', alert()));
    siren.sync(true, false);
    expect(audio.stop).toHaveBeenCalled();
    expect(live()).toBe(0);
  });

  it('a still-running alert with the siren on keeps repeating after a sync', () => {
    const { siren, live } = make();
    siren.handle(tr('start', alert()));
    siren.sync(true, true);
    expect(live()).toBe(1);
  });

  describe('server restart (ADR 0013 decisions 8-9)', () => {
    it('an abrupt end followed by a start shortly after is the same alert: no new siren, the 60 s repeat resumes', () => {
      const { siren, audio, clock, live, tick } = make();
      siren.handle(tr('start', alert()));
      audio.play.mockClear();
      siren.handle(tr('end', none, true));
      expect(live()).toBe(0);
      clock.t += 5_000;
      siren.handle(tr('start', alert({ since: '2026-01-05T10:30:00.000Z' })));
      expect(audio.play).not.toHaveBeenCalled();
      expect(live()).toBe(1);
      tick(); // the first repeat, 60 s later
      expect(audio.play).toHaveBeenCalledTimes(1);
    });

    it('a start long after an abrupt end is a new alert: it sounds', () => {
      const { siren, audio, clock } = make();
      siren.handle(tr('end', none, true));
      clock.t += REPLAY_WINDOW_MS + 1;
      siren.handle(tr('start', alert()));
      expect(audio.play).toHaveBeenCalledTimes(1);
    });

    it('a normal end (with clearedAt) then a new start sounds at once', () => {
      const { siren, audio, clock } = make();
      siren.handle(tr('end', none, false));
      clock.t += 1_000;
      siren.handle(tr('start', alert()));
      expect(audio.play).toHaveBeenCalledTimes(1);
    });

    it('the suppression is used up by one start; the next start sounds', () => {
      const { siren, audio, clock } = make();
      siren.handle(tr('end', none, true));
      clock.t += 1_000;
      siren.handle(tr('start', alert()));
      siren.handle(tr('end', none));
      siren.handle(tr('start', alert()));
      expect(audio.play).toHaveBeenCalledTimes(1);
    });

    it('an escalation after a silent replay still sounds (real news)', () => {
      const { siren, audio } = make();
      siren.handle(tr('end', none, true));
      siren.handle(tr('start', alert()));
      siren.handle(tr('escalate', alert({ level: 'red' })));
      expect(audio.play).toHaveBeenCalledTimes(1);
    });
  });

  it('stop() leaves no timer behind', () => {
    const { siren, audio, live } = make();
    siren.handle(tr('start', alert()));
    siren.stop();
    expect(live()).toBe(0);
    expect(audio.stop).toHaveBeenCalled();
  });
});

describe('the all-clear sound', () => {
  const clearedAt = '2026-01-05T10:20:00.000Z';
  const T = Date.parse(clearedAt);
  const over = (a: Partial<PlayerAlert> = {}) => alert({ level: 'none', clearedAt, ...a });
  const build = (serverTime = T + 2_000) => {
    const audio = { play: vi.fn(), stop: vi.fn(), chime: vi.fn() };
    const siren = createSiren({ audio, serverTime: () => serverTime, setTimer: () => () => {} });
    return { siren, audio };
  };

  it('chimes once at a real end, after the siren was stopped', () => {
    const { siren, audio } = build();
    siren.handle(tr('end', over()));
    expect(audio.chime).toHaveBeenCalledTimes(1);
    expect(audio.stop.mock.invocationCallOrder[0]!).toBeLessThan(
      audio.chime.mock.invocationCallOrder[0]!,
    );
    expect(audio.play).not.toHaveBeenCalled();
  });

  it('is silent for an abrupt end', () => {
    const { siren, audio } = build();
    siren.handle(tr('end', over(), true));
    expect(audio.chime).not.toHaveBeenCalled();
  });

  it('is silent when the organization turned the siren off', () => {
    const { siren, audio } = build();
    siren.handle(tr('end', over({ siren: false })));
    expect(audio.chime).not.toHaveBeenCalled();
  });

  it('is silent when the 60 s "all clear" screen is already over (reconnected late)', () => {
    const { siren, audio } = build(T + 5 * 60_000);
    siren.handle(tr('end', over()));
    expect(audio.chime).not.toHaveBeenCalled();
  });
});

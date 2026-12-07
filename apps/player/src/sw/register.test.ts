import { describe, expect, it, vi } from 'vitest';
import {
  kyivSeconds,
  msUntilReload,
  scheduleNightlyReload,
  RETRY_MS,
  type NightlyDeps,
} from './nightly.js';
import { UPDATE_EVERY_MS, registerServiceWorker, type RegisterEnv } from './register.js';

function env(over: Partial<RegisterEnv> = {}) {
  const fns: Record<string, () => void> = {};
  const update = vi.fn(async () => undefined);
  const timers: { fn: () => void; ms: number; off: ReturnType<typeof vi.fn> }[] = [];
  const e: RegisterEnv = {
    serviceWorker: { register: vi.fn(async () => ({ update })) },
    secure: true,
    listen: (ev, fn) => {
      fns[ev] = fn;
      return () => delete fns[ev];
    },
    setInterval: (fn, ms) => {
      const off = vi.fn();
      timers.push({ fn, ms, off });
      return off;
    },
    ...over,
  };
  return { e, fns, update, timers };
}

describe('registerServiceWorker', () => {
  it('registers /sw.js with scope / and no HTTP cache for the script', async () => {
    const { e } = env();
    await registerServiceWorker(e);
    expect(e.serviceWorker!.register).toHaveBeenCalledWith('/sw.js', {
      scope: '/',
      updateViaCache: 'none',
    });
  });

  it('checks for a new worker every hour, on online and when the page is shown', async () => {
    const { e, fns, update, timers } = env();
    await registerServiceWorker(e);
    expect(timers[0]!.ms).toBe(UPDATE_EVERY_MS);
    timers[0]!.fn();
    fns.online!();
    fns.visible!();
    expect(update).toHaveBeenCalledTimes(3);
  });

  it('stopping removes every check', async () => {
    const { e, fns, timers } = env();
    const stop = await registerServiceWorker(e);
    stop();
    expect(timers[0]!.off).toHaveBeenCalled();
    expect(fns.online).toBeUndefined();
  });

  it.each([
    ['no service worker support (old WebView)', { serviceWorker: undefined }],
    ['an insecure origin (plain http)', { secure: false }],
  ])('does nothing and does not throw: %s', async (_n, over) => {
    const { e, timers } = env(over as Partial<RegisterEnv>);
    await expect(registerServiceWorker(e)).resolves.toBeTypeOf('function');
    expect(timers).toHaveLength(0);
  });

  it('a rejected registration (private mode, quota) is swallowed', async () => {
    const { e, timers } = env({
      serviceWorker: { register: vi.fn(async () => Promise.reject(new Error('SecurityError'))) },
    });
    await expect(registerServiceWorker(e)).resolves.toBeTypeOf('function');
    expect(timers).toHaveLength(0);
  });

  it('a failing update() is swallowed', async () => {
    const { e, fns } = env({
      serviceWorker: {
        register: vi.fn(async () => ({ update: () => Promise.reject(new Error('offline')) })),
      },
    });
    await registerServiceWorker(e);
    expect(() => fns.online!()).not.toThrow();
    await Promise.resolve();
  });
});

describe('msUntilReload (window 03:00-05:00 Europe/Kyiv)', () => {
  // January: Kyiv = UTC+2. 2026-01-07 01:00Z = 03:00 Kyiv.
  const kyiv = (h: number, m = 0) => Date.UTC(2026, 0, 7, h - 2, m);
  it('lands inside the window, spread by the random number', () => {
    const now = kyiv(12);
    expect(msUntilReload(now, 0) / 1000).toBe(15 * 3_600); // 12:00 -> 03:00 next day
    expect(msUntilReload(now, 0.5) / 1000).toBe(16 * 3_600); // 04:00
    expect(msUntilReload(now, 0.999999) / 1000).toBeLessThan(17 * 3_600);
  });
  it('before the window: the same night; inside it with the moment ahead: soon', () => {
    expect(msUntilReload(kyiv(1), 0) / 1000).toBe(2 * 3_600);
    expect(msUntilReload(kyiv(3, 30), 0.5) / 1000).toBe(30 * 60); // 04:00 target
  });
  it('after its random moment today: tomorrow', () => {
    expect(msUntilReload(kyiv(4, 30), 0.5) / 1000).toBe(23.5 * 3_600);
  });
  it.each([
    ['spring forward', Date.UTC(2027, 2, 27, 10)], // 2027-03-28 03:00 -> 04:00 Kyiv
    ['fall back', Date.UTC(2027, 9, 30, 9)], // 2027-10-31 04:00 -> 03:00 Kyiv
  ])('still lands inside the window on the %s night', (_n, from) => {
    for (const r of [0, 0.25, 0.5, 0.75, 0.999]) {
      const sec = kyivSeconds(from + msUntilReload(from, r));
      expect(sec).toBeGreaterThanOrEqual(3 * 3_600);
      expect(sec).toBeLessThan(6 * 3_600); // the shifted hour may push it to 04:00-06:00 at worst
    }
  });
  it('does not depend on the zone of the device', () => {
    const was = process.env.TZ;
    process.env.TZ = 'America/New_York';
    const a = msUntilReload(kyiv(12), 0.25);
    process.env.TZ = was;
    expect(a / 1000).toBe(15.5 * 3_600);
  });
});

describe('scheduleNightlyReload', () => {
  let last: number | null = null;
  function deps(over: Partial<NightlyDeps> = {}) {
    last = null;
    const timers: { fn: () => void; ms: number }[] = [];
    const reload = vi.fn();
    const d: NightlyDeps = {
      now: () => Date.UTC(2026, 0, 7, 1, 30), // 03:30 Kyiv: inside the night
      deviceNow: () => Date.UTC(2026, 0, 7, 1, 30),
      random: () => 0.5,
      quiet: () => true,
      online: () => true,
      reload,
      lastReloadAt: () => last,
      markReload: (ms) => (last = ms),
      setTimeout: (fn, ms) => {
        const t = { fn, ms };
        timers.push(t);
        return () => timers.splice(timers.indexOf(t), 1);
      },
      ...over,
    };
    return { d, timers, reload };
  }
  it('reloads at the chosen moment of the window', () => {
    const { d, timers, reload } = deps();
    scheduleNightlyReload(d);
    expect(timers[0]!.ms).toBe(msUntilReload(d.now(), 0.5));
    timers[0]!.fn();
    expect(reload).toHaveBeenCalledTimes(1);
  });
  it('an alert on screen or no network: not now, look again in 10 minutes', () => {
    let quiet = false;
    let online = true;
    const { d, timers, reload } = deps({
      now: () => Date.UTC(2026, 0, 7, 1, 30), // 03:30 Kyiv: inside the night
      quiet: () => quiet,
      online: () => online,
    });
    scheduleNightlyReload(d);
    timers.shift()!.fn();
    expect(reload).not.toHaveBeenCalled();
    expect(timers[0]!.ms).toBe(RETRY_MS);
    quiet = true;
    online = false;
    timers.shift()!.fn();
    expect(reload).not.toHaveBeenCalled();
    online = true;
    timers.shift()!.fn();
    expect(reload).toHaveBeenCalledTimes(1);
  });
  it('retries stop at 07:00 Kyiv: a board that was offline all night waits for the next night', () => {
    const kyivT = (h: number, m: number) => Date.UTC(2026, 0, 7, h - 2, m);
    let t = kyivT(6, 55);
    const { d, timers, reload } = deps({ now: () => t, online: () => false });
    scheduleNightlyReload(d);
    t = kyivT(6, 55);
    timers.shift()!.fn();
    expect(timers[0]!.ms).toBe(RETRY_MS); // still the night: retry
    t = kyivT(7, 5);
    timers.shift()!.fn();
    expect(reload).not.toHaveBeenCalled();
    expect(timers[0]!.ms).toBeGreaterThan(15 * 3_600_000); // the next night
  });
  it('a second reload the same night is skipped, the next one comes a night later', () => {
    const { d, timers, reload } = deps();
    scheduleNightlyReload(d);
    timers.shift()!.fn();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(last).toBe(d.deviceNow());
    // The reloaded page schedules again with another random moment, a little later the same night.
    const saved = last;
    const t2 = deps({
      now: () => d.now() + 600_000,
      deviceNow: () => d.deviceNow() + 600_000,
      lastReloadAt: () => saved,
    });
    scheduleNightlyReload(t2.d);
    t2.timers.shift()!.fn();
    expect(t2.reload).not.toHaveBeenCalled();
    expect(t2.timers[0]!.ms).toBeGreaterThan(20 * 3_600_000);
  });
  it('the server offset arrives after arming: a timer firing outside the night re-arms, no reload', () => {
    // Armed with a device clock 9 h behind: by server time the timer fires at midday.
    let t = Date.UTC(2026, 0, 7, 1, 0);
    const { d, timers, reload } = deps({ now: () => t });
    scheduleNightlyReload(d);
    t = Date.UTC(2026, 0, 7, 10, 0); // 12:00 Kyiv
    timers.shift()!.fn();
    expect(reload).not.toHaveBeenCalled();
    expect(timers[0]!.ms).toBe(msUntilReload(t, 0.5));
  });
  it('the marker is device time: a clock offset does not change the one-per-night gap', () => {
    const device = Date.UTC(2020, 0, 1);
    const { d, timers, reload } = deps({ deviceNow: () => device });
    scheduleNightlyReload(d);
    timers.shift()!.fn();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(last).toBe(device);
  });
  it('cancel stops it', () => {
    const { d, timers } = deps();
    scheduleNightlyReload(d)();
    expect(timers).toHaveLength(0);
  });
});

import { describe, expect, it } from 'vitest';
import {
  currentLang,
  MAX_CLOCK_SKEW_MS,
  msToNextSwitch,
  rotationOf,
  rotationStep,
  serverOffset,
} from './rotation.js';

const T0 = Date.UTC(2026, 0, 7, 10, 0, 0); // a multiple of 10, 15, 20, 30, 60 s

describe('currentLang', () => {
  it('follows the chosen order, one language per interval, and wraps around', () => {
    const r = { langs: ['uk', 'en', 'de'], seconds: 10 };
    const at = (s: number) => currentLang(r, T0 + s * 1000);
    expect([0, 9.999, 10, 19.9, 20, 29.9, 30, 40].map(at)).toEqual([
      'uk',
      'uk',
      'en',
      'en',
      'de',
      'de',
      'uk',
      'en',
    ]);
  });
  it('a single language never rotates', () => {
    for (const s of [0, 10, 100, 12345])
      expect(currentLang({ langs: ['en'], seconds: 10 }, T0 + s * 1000)).toBe('en');
  });
  it('the order in the settings is the order on the board (en before uk)', () => {
    expect(currentLang({ langs: ['en', 'uk'], seconds: 20 }, T0)).toBe('en');
    expect(currentLang({ langs: ['en', 'uk'], seconds: 20 }, T0 + 20_000)).toBe('uk');
  });
  it('screens with the same settings agree at the same moment (no per-screen drift)', () => {
    const r = { langs: ['uk', 'en'], seconds: 15 };
    expect(currentLang(r, T0 + 31_000)).toBe(currentLang(r, T0 + 44_999));
  });
  it('empty list falls back to Ukrainian; an out-of-range or fractional interval is clamped to 10..60', () => {
    expect(currentLang({ langs: [], seconds: 15 }, T0)).toBe('uk');
    expect(rotationStep({ langs: ['uk', 'en'], seconds: 1 }, T0 + 10_000)).toBe(
      rotationStep({ langs: ['uk', 'en'], seconds: 10 }, T0 + 10_000),
    );
    expect(msToNextSwitch(1, T0)).toBe(10_000);
    expect(msToNextSwitch(1000, T0)).toBe(60_000);
    expect(msToNextSwitch(Number.NaN, T0)).toBe(15_000);
  });
  it('works for negative and huge clocks without throwing', () => {
    const r = { langs: ['uk', 'en'], seconds: 10 };
    expect(['uk', 'en']).toContain(currentLang(r, -5_000));
    expect(['uk', 'en']).toContain(currentLang(r, 8.64e15));
  });
});

describe('msToNextSwitch', () => {
  it('is the time left until the next boundary', () => {
    expect(msToNextSwitch(10, T0)).toBe(10_000);
    expect(msToNextSwitch(10, T0 + 3_500)).toBe(6_500);
    expect(msToNextSwitch(10, T0 + 9_999)).toBe(1);
  });
});

describe('rotationOf (state cached before 4.2)', () => {
  it('uses the sent rotation', () => {
    const languages = [
      { code: 'uk', name: 'Українська', strings: {} },
      { code: 'en', name: 'English', strings: {} },
    ];
    expect(rotationOf({ langRotation: { langs: ['en'], seconds: 30 }, languages })).toEqual({
      langs: ['en'],
      seconds: 30,
    });
  });
  it('without it shows the first language only, never rotates', () => {
    expect(
      rotationOf({ languages: [{ code: 'en', name: 'English', strings: {} }] } as never),
    ).toEqual({ langs: ['en'], seconds: 15 });
    expect(rotationOf(null)).toEqual({ langs: ['uk'], seconds: 15 });
  });
  it('drops codes that have no language data and falls back to the first language', () => {
    const languages = [
      { code: 'uk', name: 'Українська', strings: {} },
      { code: 'en', name: 'English', strings: {} },
    ];
    expect(
      rotationOf({ langRotation: { langs: ['de', 'en'], seconds: 20 }, languages }).langs,
    ).toEqual(['en']);
    expect(rotationOf({ langRotation: { langs: ['de'], seconds: 20 }, languages }).langs).toEqual([
      'uk',
    ]);
  });
});

describe('serverOffset (device clock vs server time)', () => {
  const server = '2026-01-07T10:00:00.000Z';
  it('is server minus device', () => {
    expect(serverOffset(server, T0 + 5 * 60_000)).toBe(-5 * 60_000);
    expect(serverOffset(server, T0 - 90_000)).toBe(90_000);
    expect(serverOffset(server, T0)).toBe(0);
  });
  it('ignores a missing, unparsable or absurd server time (a stale cache, a broken clock)', () => {
    expect(serverOffset(undefined, T0)).toBe(0);
    expect(serverOffset('nonsense', T0)).toBe(0);
    expect(serverOffset(server, T0 + MAX_CLOCK_SKEW_MS + 1)).toBe(0);
    expect(serverOffset(server, T0 - MAX_CLOCK_SKEW_MS - 1)).toBe(0);
    expect(serverOffset(server, T0 + MAX_CLOCK_SKEW_MS)).toBe(-MAX_CLOCK_SKEW_MS);
  });
  it('a TV 5 minutes off lands in the same slot as the server', () => {
    const r = { langs: ['uk', 'en', 'de'], seconds: 10 };
    for (const s of [0, 3, 10, 17, 25]) {
      const serverNow = T0 + s * 1000;
      const device = serverNow + 5 * 60_000 + 7_000; // slow-motion: 5 min 7 s fast
      const offset = serverOffset(new Date(serverNow).toISOString(), device);
      expect(currentLang(r, device + offset)).toBe(currentLang(r, serverNow));
    }
  });
});

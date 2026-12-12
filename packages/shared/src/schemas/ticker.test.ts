import { describe, expect, it } from 'vitest';
import {
  pruneZones,
  sameIds,
  DEFAULT_TICKER,
  TICKER_LIMITS,
  playerTicker,
  tickerUpdateSchema,
  toTicker,
} from './ticker.js';
import { playerStateSchema } from './player-state.js';

const ok = (v: unknown) => tickerUpdateSchema.safeParse(v).success;

describe('tickerUpdateSchema', () => {
  it('accepts a normal value and an empty one', () => {
    expect(ok({ enabled: true, speed: 'normal', texts: { uk: 'Прийом без черги' } })).toBe(true);
    expect(ok({ enabled: false, speed: 'slow', texts: {} })).toBe(true);
  });
  it('rejects unknown speed, unknown keys, bad codes, too long and unsafe text', () => {
    expect(ok({ enabled: true, speed: 'turbo', texts: {} })).toBe(false);
    expect(ok({ enabled: true, speed: 'fast', texts: {}, html: 1 })).toBe(false);
    expect(ok({ enabled: true, speed: 'fast', texts: { 'EN!': 'x' } })).toBe(false);
    expect(
      ok({ enabled: true, speed: 'fast', texts: { uk: 'я'.repeat(TICKER_LIMITS.text + 1) } }),
    ).toBe(false);
    expect(ok({ enabled: true, speed: 'fast', texts: { uk: 'a‮b' } })).toBe(false);
    expect(ok({ enabled: true, speed: 'fast', texts: { uk: 'a\nb' } })).toBe(false);
  });
  it('limits the number of languages', () => {
    const code = (i: number) =>
      `a${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`;
    const texts = Object.fromEntries(Array.from({ length: 31 }, (_, i) => [code(i), 'x']));
    expect(ok({ enabled: true, speed: 'fast', texts: { ...texts } })).toBe(false);
    delete texts[code(30)];
    expect(ok({ enabled: true, speed: 'fast', texts })).toBe(true);
  });
  it('trims and drops empty texts', () => {
    const r = tickerUpdateSchema.parse({
      enabled: true,
      speed: 'fast',
      texts: { uk: '  hi  ', en: '   ' },
    });
    expect(r.texts).toEqual({ uk: 'hi' });
  });
});

describe('toTicker', () => {
  it('falls back to the default for garbage', () => {
    for (const v of [null, 5, 'x', [], {}]) expect(toTicker(v)).toEqual(DEFAULT_TICKER);
  });
  it('keeps good parts and drops bad ones', () => {
    expect(
      toTicker({ enabled: true, speed: 'nope', texts: { uk: 'a', en: 5, 'X!': 'b' } }),
    ).toEqual({
      enabled: true,
      speed: 'normal',
      texts: { uk: 'a' },
      floorIds: [],
      from: null,
      to: null,
    });
  });
  it('keeps a good period and floors, drops bad ones', () => {
    expect(
      toTicker({ from: '2026-01-15T10:00', to: 'nope', floorIds: ['f1', 'f1', 'f2'] }),
    ).toMatchObject({ from: '2026-01-15T10:00', to: null, floorIds: ['f1', 'f2'] });
    expect(toTicker({ floorIds: 'x', from: 5 })).toMatchObject({ floorIds: [], from: null });
  });
});

describe('tickerUpdateSchema period and zones', () => {
  const base = { enabled: true, speed: 'normal', texts: { uk: 'a' } };
  it('defaults: no period, every screen', () => {
    expect(tickerUpdateSchema.parse(base)).toMatchObject({ floorIds: [], from: null, to: null });
  });
  it('accepts a forward period, one-sided periods and clears with null', () => {
    expect(ok({ ...base, from: '2026-01-15T10:00', to: '2026-01-15T10:01' })).toBe(true);
    expect(ok({ ...base, from: '2026-01-15T10:00' })).toBe(true);
    expect(ok({ ...base, to: '2026-01-15T10:00', from: null })).toBe(true);
  });
  it('refuses end <= start, impossible dates, wrong formats and too long periods', () => {
    expect(ok({ ...base, from: '2026-01-15T10:00', to: '2026-01-15T10:00' })).toBe(false);
    expect(ok({ ...base, from: '2026-01-15T10:00', to: '2026-01-14T10:00' })).toBe(false);
    expect(ok({ ...base, from: '2026-02-30T10:00' })).toBe(false);
    expect(ok({ ...base, from: '2026-01-15 10:00' })).toBe(false);
    expect(ok({ ...base, from: '2026-01-15T10:00:30' })).toBe(false);
    expect(ok({ ...base, from: '2026-01-01T00:00', to: '2027-01-01T00:00' })).toBe(true);
    expect(ok({ ...base, from: '2026-01-01T00:00', to: '2027-01-03T00:00' })).toBe(false);
  });
  it('dedupes floors and bounds their number', () => {
    expect(tickerUpdateSchema.parse({ ...base, floorIds: ['a', 'a', 'b'] }).floorIds).toEqual([
      'a',
      'b',
    ]);
    const many = Array.from({ length: 201 }, (_, i) => `f${i}`);
    expect(ok({ ...base, floorIds: many })).toBe(false);
    expect(ok({ ...base, floorIds: [''] })).toBe(false);
  });
});

describe('playerTicker', () => {
  const t = {
    ...DEFAULT_TICKER,
    enabled: true,
    speed: 'fast' as const,
    texts: { uk: 'a', en: 'b', de: 'c' },
  };
  it('is absent when disabled or without any text', () => {
    expect(playerTicker({ ...t, enabled: false }, ['uk'])).toBeUndefined();
    expect(playerTicker({ ...t, texts: {} }, ['uk'])).toBeUndefined();
  });
  it('carries only uk and the rotation languages', () => {
    expect(playerTicker(t, ['uk', 'en'])).toEqual({ speed: 'fast', texts: { uk: 'a', en: 'b' } });
    expect(playerTicker(t, ['en'])).toEqual({ speed: 'fast', texts: { uk: 'a', en: 'b' } });
  });
  it('sends the period as ISO instants (Kyiv wall time converted)', () => {
    expect(
      playerTicker({ ...t, from: '2026-01-15T12:00', to: '2026-07-15T12:00' }, ['uk']),
    ).toMatchObject({ from: '2026-01-15T10:00:00.000Z', to: '2026-07-15T09:00:00.000Z' });
  });
  describe('scope', () => {
    const z = { ...t, floorIds: ['f1', 'f2'] };
    it('empty zones = every screen', () => {
      expect(playerTicker(t, ['uk'], { floorId: 'f9' })).toBeDefined();
      expect(playerTicker(t, ['uk'], { floorId: null })).toBeDefined();
    });
    it('a floor screen needs its floor; an all-floors screen needs any floor', () => {
      expect(playerTicker(z, ['uk'], { floorId: 'f1' })).toBeDefined();
      expect(playerTicker(z, ['uk'], { floorId: 'f3' })).toBeUndefined();
      expect(playerTicker(z, ['uk'], { floorId: null })).toBeDefined();
    });
    it('the period is never judged by the server: an ended or future one is sent as is', () => {
      const ended = { ...t, to: '2026-01-15T12:00' };
      expect(playerTicker(ended, ['uk'], { floorId: null })?.to).toBe('2026-01-15T10:00:00.000Z');
      expect(
        playerTicker({ ...t, from: '2026-02-01T00:00' }, ['uk'], { floorId: null }),
      ).toBeDefined();
    });
  });
});

describe('player state', () => {
  const base = {
    serverTime: 'x',
    organization: { name: 'n', subtitle: '', logoUrl: null },
    floor: null,
    look: { theme: 'blue', largeText: false },
    doctors: [],
  };
  it('parses without ticker (old server) and drops a malformed one', () => {
    expect(playerStateSchema.parse(base).ticker).toBeUndefined();
    expect(playerStateSchema.parse({ ...base, ticker: { speed: 1 } }).ticker).toBeUndefined();
    expect(
      playerStateSchema.parse({ ...base, ticker: { speed: 'slow', texts: { uk: 'a' } } }).ticker,
    ).toEqual({ speed: 'slow', texts: { uk: 'a' } });
  });
  it('keeps a period and drops a malformed bound', () => {
    const t = { speed: 'slow', texts: { uk: 'a' } };
    const iso = '2026-01-15T10:00:00.000Z';
    expect(playerStateSchema.parse({ ...base, ticker: { ...t, from: iso } }).ticker).toEqual({
      ...t,
      from: iso,
    });
    expect(playerStateSchema.parse({ ...base, ticker: { ...t, to: 'later' } }).ticker).toEqual(t);
  });
});

describe('zones helpers', () => {
  const base = { enabled: true, speed: 'normal', texts: {}, from: null, to: null } as const;
  it('sameIds ignores order', () => {
    expect(sameIds(['a', 'b'], ['b', 'a'])).toBe(true);
    expect(sameIds(['a'], ['a', 'b'])).toBe(false);
    expect(sameIds([], [])).toBe(true);
  });
  it('pruneZones drops deleted floors; lost only when zones were chosen and none is left', () => {
    const live = new Set(['a']);
    expect(pruneZones({ ...base, floorIds: ['a', 'x'] }, live)).toMatchObject({
      ticker: { floorIds: ['a'] },
      lost: false,
    });
    expect(pruneZones({ ...base, floorIds: ['x'] }, live)).toMatchObject({
      ticker: { floorIds: [] },
      lost: true,
    });
    expect(pruneZones({ ...base, floorIds: [] }, live).lost).toBe(false);
  });
});

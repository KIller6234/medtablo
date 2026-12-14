import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LANG_ROTATION,
  effectiveLangs,
  langRotationUpdateSchema,
  LANG_ROTATION_SECONDS,
  toLangRotation,
  toNightReload,
} from './lang-rotation.js';
import { playerStateSchema } from './player-state.js';

const ok = (v: unknown) => langRotationUpdateSchema.safeParse(v).success;

describe('langRotationUpdateSchema', () => {
  it('accepts the bounds 10 and 60 and a typical list', () => {
    expect(ok({ langs: ['uk', 'en'], seconds: 10 })).toBe(true);
    expect(ok({ langs: ['uk', 'en'], seconds: 60 })).toBe(true);
    expect(ok({ langs: ['en'], seconds: 15 })).toBe(true);
    expect(ok({ langs: ['uk', 'pt-BR', 'zh-Hant-TW'], seconds: 20 })).toBe(true);
  });
  it('rejects seconds outside 10..60, fractions and non-numbers', () => {
    for (const seconds of [9, 61, 0, -10, 15.5, '15', null, NaN, Infinity])
      expect(ok({ langs: ['uk'], seconds }), String(seconds)).toBe(false);
    expect(ok({ langs: ['uk'] })).toBe(false);
  });
  it('rejects an empty list, duplicates, malformed codes and too many languages', () => {
    expect(ok({ langs: [], seconds: 15 })).toBe(false);
    expect(ok({ langs: ['uk', 'uk'], seconds: 15 })).toBe(false);
    for (const bad of ['', 'U', 'EN', 'english', 'en_US', 'e', 'de!', 5, null, 'a'.repeat(40)])
      expect(ok({ langs: ['uk', bad], seconds: 15 }), String(bad)).toBe(false);
    const many = Array.from(
      { length: 31 },
      (_, i) => `a${String.fromCharCode(97 + (i % 26))}${i < 26 ? '' : 'x'}`,
    );
    expect(ok({ langs: many, seconds: 15 })).toBe(false);
  });
  it('is strict: unknown keys are refused', () => {
    expect(ok({ langs: ['uk'], seconds: 15, organizationId: 'x' })).toBe(false);
    expect(ok({ langs: ['uk'], seconds: 15, available: [] })).toBe(false);
  });
  it('exposes the documented bounds', () => {
    expect(LANG_ROTATION_SECONDS).toEqual({ min: 10, max: 60 });
    expect(DEFAULT_LANG_ROTATION).toEqual({ langs: ['uk', 'en'], seconds: 15 });
  });
});

describe('toLangRotation (stored JSON, may be anything)', () => {
  it('passes a valid value through', () => {
    expect(toLangRotation({ langs: ['en', 'uk'], seconds: 30 })).toEqual({
      langs: ['en', 'uk'],
      seconds: 30,
    });
  });
  it('falls back to the default per part', () => {
    expect(toLangRotation(null)).toEqual(DEFAULT_LANG_ROTATION);
    expect(toLangRotation({})).toEqual(DEFAULT_LANG_ROTATION);
    expect(toLangRotation({ langs: ['en'] })).toEqual({ langs: ['en'], seconds: 15 });
    expect(toLangRotation({ langs: 'en', seconds: 99 })).toEqual(DEFAULT_LANG_ROTATION);
    expect(toLangRotation({ langs: ['uk', 'uk', 'xx!'], seconds: 12 })).toEqual({
      langs: ['uk'],
      seconds: 12,
    });
  });
});

describe('effectiveLangs', () => {
  it('keeps the chosen order and drops unavailable codes and duplicates', () => {
    expect(effectiveLangs(['en', 'de', 'uk', 'en'], ['uk', 'en'])).toEqual(['en', 'uk']);
  });
  it('is Ukrainian when nothing chosen is available', () => {
    expect(effectiveLangs(['de'], ['uk', 'en'])).toEqual(['uk']);
    expect(effectiveLangs([], ['uk'])).toEqual(['uk']);
  });
});

describe('player state carries the rotation', () => {
  const base = {
    serverTime: 't',
    organization: { name: 'A', subtitle: '', logoUrl: null },
    floor: null,
    look: { theme: 'blue', largeText: false },
    doctors: [],
  };
  it('defaults when an older state has none', () => {
    expect(playerStateSchema.parse(base).langRotation).toEqual(DEFAULT_LANG_ROTATION);
  });
  it('refuses an out-of-range interval', () => {
    expect(
      playerStateSchema.safeParse({ ...base, langRotation: { langs: ['uk'], seconds: 5 } }).success,
    ).toBe(false);
  });
});

describe('night reload switch (R1.8b)', () => {
  it('PUT accepts the switch alone, strictly, and the old full body', () => {
    expect(ok({ nightReload: false })).toBe(true);
    expect(ok({ nightReload: true })).toBe(true);
    expect(ok({ langs: ['uk'], seconds: 15 })).toBe(true);
    expect(ok({ nightReload: 'no' })).toBe(false);
    expect(ok({ nightReload: false, seconds: 15 })).toBe(false);
    expect(ok({ nightReload: false, extra: 1 })).toBe(false);
    expect(ok({})).toBe(false);
  });
  it('a stored value that is not a boolean means ON (the default)', () => {
    expect(toNightReload(undefined)).toBe(true);
    expect(toNightReload('false')).toBe(true);
    expect(toNightReload(0)).toBe(true);
    expect(toNightReload(null)).toBe(true);
    expect(toNightReload(false)).toBe(false);
    expect(toNightReload(true)).toBe(true);
  });
  it('the player state carries it only as false; garbage is dropped', () => {
    const base = {
      serverTime: '2026-01-05T10:00:00Z',
      organization: { name: 'A', subtitle: '', logoUrl: null },
      floor: null,
      look: { theme: 'blue', largeText: false },
      doctors: [],
    };
    expect(playerStateSchema.parse({ ...base, nightReload: false }).nightReload).toBe(false);
    expect(playerStateSchema.parse(base).nightReload).toBeUndefined();
    expect(playerStateSchema.parse({ ...base, nightReload: 'x' }).nightReload).toBeUndefined();
  });
});

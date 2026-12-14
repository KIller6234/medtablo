import { describe, expect, it } from 'vitest';
import {
  BOARD_VIEW_LIMITS,
  DEFAULT_BOARD_VIEW,
  boardViewUpdateSchema,
  toBoardView,
} from './board-view.js';
import { langRotationUpdateSchema, langRotationViewSchema } from './lang-rotation.js';
import { playerStateSchema } from './player-state.js';

const ok = (v: unknown) => boardViewUpdateSchema.safeParse(v).success;
const put = (rowsPerPage: unknown, pageSeconds: unknown) => ({
  boardView: { rowsPerPage, pageSeconds },
});

describe('board view limits (R1.7)', () => {
  it('documents rows 3..15 (7) and period 5..60 s (10)', () => {
    expect(BOARD_VIEW_LIMITS).toEqual({
      rowsMin: 3,
      rowsMax: 15,
      secondsMin: 5,
      secondsMax: 60,
    });
    expect(DEFAULT_BOARD_VIEW).toEqual({ rowsPerPage: 7, pageSeconds: 10 });
  });
  it('accepts the bounds', () => {
    expect(ok(put(3, 5))).toBe(true);
    expect(ok(put(15, 60))).toBe(true);
    expect(ok(put(7, 10))).toBe(true);
  });
  it('refuses out of range, fractions, strings, nulls, extra keys and a missing field', () => {
    for (const bad of [2, 16, 0, -1, 7.5, '7', null, NaN, Infinity])
      expect(ok(put(bad, 10)), `rows ${String(bad)}`).toBe(false);
    for (const bad of [4, 61, 0, -5, 10.5, '10', null, NaN])
      expect(ok(put(7, bad)), `seconds ${String(bad)}`).toBe(false);
    expect(ok({ boardView: { rowsPerPage: 7 } })).toBe(false);
    expect(ok({ boardView: { rowsPerPage: 7, pageSeconds: 10, x: 1 } })).toBe(false);
    expect(ok({ boardView: put(7, 10).boardView, nightReload: true })).toBe(false);
    expect(ok({})).toBe(false);
  });
  it('is one of the bodies of the lang-rotation PUT', () => {
    expect(langRotationUpdateSchema.safeParse(put(9, 20)).success).toBe(true);
    expect(langRotationUpdateSchema.safeParse(put(99, 20)).success).toBe(false);
  });
});

describe('toBoardView (stored JSON may be anything)', () => {
  it('null = not set when there is no object; per-field defaults for a damaged part', () => {
    expect(toBoardView(undefined)).toBeNull();
    expect(toBoardView('x')).toBeNull();
    expect(toBoardView([])).toBeNull();
    expect(toBoardView({ rowsPerPage: 99, pageSeconds: 'a' })).toEqual(DEFAULT_BOARD_VIEW);
    expect(toBoardView({ rowsPerPage: 12 })).toEqual({ rowsPerPage: 12, pageSeconds: 10 });
    expect(toBoardView({ rowsPerPage: 3, pageSeconds: 60 })).toEqual({
      rowsPerPage: 3,
      pageSeconds: 60,
    });
  });
  it('an explicit 7 / 10 is a value, not "not set"', () => {
    expect(toBoardView({ rowsPerPage: 7, pageSeconds: 10 })).toEqual({
      rowsPerPage: 7,
      pageSeconds: 10,
    });
  });
});

describe('where it travels', () => {
  const base = {
    serverTime: 't',
    organization: { name: 'A', subtitle: '', logoUrl: null },
    floor: null,
    look: { theme: 'blue', largeText: false },
    doctors: [],
  };
  it('the admin view has it (null = not set, also when an older server sends none)', () => {
    const r = langRotationViewSchema.parse({ langs: ['uk'], seconds: 15, available: [] });
    expect(r.boardView).toBeNull();
  });
  it('the player state may carry it; garbage is dropped, never fails the state', () => {
    expect(playerStateSchema.parse({ ...base, boardView: put(9, 20).boardView }).boardView).toEqual(
      { rowsPerPage: 9, pageSeconds: 20 },
    );
    expect(playerStateSchema.parse(base).boardView).toBeUndefined();
    expect(
      playerStateSchema.parse({ ...base, boardView: put(99, 20).boardView }).boardView,
    ).toBeUndefined();
  });
  it('the all-floors shelter list is optional and bounded', () => {
    const shelters = [{ number: 1, shelter: 'A', tr: { en: { shelter: 'B' } } }];
    expect(playerStateSchema.parse({ ...base, shelters }).shelters).toEqual(shelters);
    expect(playerStateSchema.parse({ ...base, shelters: 'x' }).shelters).toBeUndefined();
  });
});

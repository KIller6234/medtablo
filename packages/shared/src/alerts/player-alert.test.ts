import { describe, expect, it } from 'vitest';
import { playerStateSchema } from '../schemas/player-state.js';
import {
  ALERT_CACHE_TTL_MS,
  NO_ALERT,
  playerAlertSchema,
  type PlayerAlert,
} from './player-alert.js';

describe('playerAlertSchema', () => {
  it('accepts the empty block and a running alert', () => {
    expect(playerAlertSchema.safeParse(NO_ALERT).success).toBe(true);
    expect(
      playerAlertSchema.safeParse({
        level: 'red',
        since: '2026-12-06T10:00:00.000Z',
        source: 'test',
        data: true,
        oblast: 21,
        map: 'N'.repeat(26) + 'R',
        clearedAt: null,
        siren: false,
      }).success,
    ).toBe(true);
  });
  it('accepts U (no provider data) in the map, rejects any other letter', () => {
    const ok = { ...NO_ALERT, map: `U${'N'.repeat(17)}U${'R'.repeat(8)}` };
    expect(playerAlertSchema.safeParse(ok).success).toBe(true);
    expect(playerAlertSchema.safeParse({ ...NO_ALERT, map: 'X'.repeat(27) }).success).toBe(false);
  });
  it.each([
    ['unknown level', { ...NO_ALERT, level: 'orange' }],
    ['unknown source', { ...NO_ALERT, source: 'other' }],
    ['oblast out of range', { ...NO_ALERT, oblast: 27 }],
    ['short map', { ...NO_ALERT, map: 'RRR' }],
    ['map with the v1 letter', { ...NO_ALERT, map: 'A'.repeat(27) }],
  ])('rejects %s', (_n, v) => {
    expect(playerAlertSchema.safeParse(v).success).toBe(false);
  });
  it('sirenSeconds defaults to 30 for a block cached by an older build and is bounded 10-60', () => {
    const old: Partial<PlayerAlert> = { ...NO_ALERT };
    delete old.sirenSeconds;
    expect(playerAlertSchema.parse(old).sirenSeconds).toBe(30);
    expect(NO_ALERT.sirenSeconds).toBe(30);
    expect(playerAlertSchema.parse({ ...NO_ALERT, sirenSeconds: 60 }).sirenSeconds).toBe(60);
    for (const v of [9, 61, 'a', 20.5])
      expect(playerAlertSchema.safeParse({ ...NO_ALERT, sirenSeconds: v }).success).toBe(false);
  });
  it('showMap defaults to true for a block cached by an older build', () => {
    const old: Partial<PlayerAlert> = { ...NO_ALERT };
    delete old.showMap;
    expect(playerAlertSchema.parse(old).showMap).toBe(true);
    expect(playerAlertSchema.parse({ ...NO_ALERT, showMap: false }).showMap).toBe(false);
    expect(playerAlertSchema.safeParse({ ...NO_ALERT, showMap: 'no' }).success).toBe(false);
  });
  it('a malformed alert never fails the schedule: the state parses without it', () => {
    const base = {
      serverTime: 'x',
      organization: { name: 'a', subtitle: '', logoUrl: null },
      floor: null,
      look: { theme: 'blue', largeText: false },
      doctors: [],
    };
    for (const alert of [{ ...NO_ALERT, level: 'orange' }, 'junk', { level: 'red' }, 42]) {
      const r = playerStateSchema.safeParse({ ...base, alert });
      expect(r.success, JSON.stringify(alert)).toBe(true);
      expect(r.success && r.data.alert).toBeUndefined();
    }
  });
  it('a state without an alert (cached by an older build) still parses', () => {
    const r = playerStateSchema.safeParse({
      serverTime: 'x',
      organization: { name: 'a', subtitle: '', logoUrl: null },
      floor: null,
      look: { theme: 'blue', largeText: false },
      doctors: [],
    });
    expect(r.success).toBe(true);
    expect(r.success && r.data.alert).toBeUndefined();
  });
  it('the cached-alert TTL is 30 minutes (ADR 0012)', () => {
    expect(ALERT_CACHE_TTL_MS).toBe(30 * 60_000);
  });
});

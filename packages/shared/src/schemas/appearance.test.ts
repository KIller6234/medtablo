import { describe, expect, it } from 'vitest';
import { playerStateSchema } from './player-state.js';
import { appearanceUpdateSchema, toLook, toThemeId } from './appearance.js';

describe('appearance schema', () => {
  it('accepts the three themes and a boolean', () => {
    for (const theme of ['blue', 'green', 'contrast'])
      expect(appearanceUpdateSchema.safeParse({ theme, largeText: true }).success).toBe(true);
  });
  it('rejects unknown theme, missing/wrong fields and extra keys', () => {
    for (const bad of [
      { theme: 'pink', largeText: false },
      { theme: 'blue' },
      { theme: 'blue', largeText: 'yes' },
      { theme: 'blue', largeText: false, organizationId: 'x' },
      { largeText: false },
      null,
    ])
      expect(appearanceUpdateSchema.safeParse(bad).success).toBe(false);
  });
  it('falls back to blue for a stored unknown value', () => {
    expect(toThemeId('green')).toBe('green');
    expect(toThemeId('light')).toBe('blue');
    expect(toThemeId(undefined)).toBe('blue');
  });
});

describe('look in the player state', () => {
  const base = {
    serverTime: 'x',
    organization: { name: 'n', subtitle: '', logoUrl: null },
    floor: null,
    doctors: [],
  };
  it('an unknown theme does not break the whole state', () => {
    const r = playerStateSchema.parse({ ...base, look: { theme: 'neon', largeText: true } });
    expect(r.look).toEqual({ theme: 'blue', largeText: true });
  });
  it('toLook normalizes an organization row', () => {
    expect(toLook({ theme: 'x', largeText: false })).toEqual({ theme: 'blue', largeText: false });
  });
});

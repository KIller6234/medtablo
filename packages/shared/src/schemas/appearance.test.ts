import { describe, expect, it } from 'vitest';
import { playerStateSchema } from './player-state.js';
import {
  appearanceUpdateSchema,
  ORGANIZATION_LIMITS,
  organizationProfileUpdateSchema,
  toLook,
  toThemeId,
} from './appearance.js';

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

describe('organization profile schema', () => {
  it('trims both fields and allows an empty subtitle', () => {
    expect(
      organizationProfileUpdateSchema.parse({ name: '  Поліклініка №1 ', subtitle: ' ' }),
    ).toEqual({ name: 'Поліклініка №1', subtitle: '' });
  });
  it('rejects an empty or whitespace name, too long text, control chars and extra keys', () => {
    for (const bad of [
      { name: '', subtitle: '' },
      { name: '   ', subtitle: '' },
      { name: 'a'.repeat(ORGANIZATION_LIMITS.name + 1), subtitle: '' },
      { name: 'a', subtitle: 'b'.repeat(ORGANIZATION_LIMITS.subtitle + 1) },
      { name: 'a‮b', subtitle: '' },
      { name: 'a', subtitle: 'x\ny' },
      { name: 'a', subtitle: '', logoUrl: 'http://x' },
      { name: 'a', subtitle: '', organizationId: 'x' },
      { name: 'a' },
      { subtitle: '' },
      { name: 1, subtitle: '' },
      null,
    ])
      expect(organizationProfileUpdateSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(
        false,
      );
  });
  it('accepts texts at the limit', () => {
    const r = organizationProfileUpdateSchema.safeParse({
      name: 'a'.repeat(ORGANIZATION_LIMITS.name),
      subtitle: 'b'.repeat(ORGANIZATION_LIMITS.subtitle),
    });
    expect(r.success).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
import { THEME_IDS } from '../schemas/appearance.js';
import { contrastRatio } from './contrast.js';
import { PALETTES, paletteVars } from './palettes.js';

/** Every text/background pair the board draws (player styles.css), with the WCAG AA minimum 4.5:1. */
const PAIRS = [
  ['text', 'bg'],
  ['text', 'rowA'],
  ['text', 'rowB'],
  ['text', 'th'],
  ['text', 'today'],
  ['todayHeadText', 'todayHead'],
  ['headText', 'head'],
  ['mute', 'bg'],
  ['mute', 'rowA'],
  ['mute', 'rowB'],
  ['mute', 'today'],
] as const;

describe('contrastRatio', () => {
  it('matches the WCAG reference values', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#ffffff', '#ffffff')).toBeCloseTo(1, 5);
    expect(contrastRatio('#767676', '#ffffff')).toBeCloseTo(4.54, 2);
  });
});

describe.each(THEME_IDS)('theme %s', (id) => {
  const p = PALETTES[id];
  it.each(PAIRS)('%s on %s is >= 4.5:1 (mute: >= 7:1)', (fg, bg) => {
    const min = fg === 'mute' ? 7 : 4.5;
    expect(contrastRatio(p[fg], p[bg]), `${fg} ${p[fg]} on ${bg} ${p[bg]}`).toBeGreaterThanOrEqual(
      min,
    );
  });
  it('the logo cross is visible on its white disc (>= 3:1)', () => {
    expect(contrastRatio(p.cross, '#ffffff')).toBeGreaterThanOrEqual(3);
  });
  it('names every CSS variable once', () => {
    const vars = paletteVars(p);
    expect(Object.keys(vars)).toHaveLength(12);
    expect(Object.values(vars).every((v) => /^#[0-9a-f]{6}$/i.test(v))).toBe(true);
  });
});

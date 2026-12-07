import { describe, expect, it } from 'vitest';
import { longestWord, softHyphens } from './hyphen.js';

const shown = (s: string) => softHyphens(s).replaceAll('\u00ad', '|');

describe('softHyphens', () => {
  it('offers syllable breaks only in long words', () => {
    expect(shown('Гастроентеролог')).toBe('Гас|троен|те|ро|лог');
    expect(shown('Педіатр')).toBe('Педіатр');
    // Shorter parts always fit after the font fit; no break is offered, so lines wrap at the hyphen.
    expect(shown('Ортопед-травматолог')).toBe('Ортопед-травматолог');
  });
  it('never changes the letters and never leaves fewer than 3 on a side', () => {
    for (const w of [
      'Гастроентеролог',
      'Дерматовенеролог',
      'Dermatovenerologist',
      'Христофоровська',
    ]) {
      const parts = softHyphens(w).split('\u00ad');
      expect(parts.join('')).toBe(w);
      expect(parts.length).toBeGreaterThan(1);
      expect(parts[0]!.length).toBeGreaterThanOrEqual(3);
      expect(parts.at(-1)!.length).toBeGreaterThanOrEqual(3);
      expect(parts.some((p) => p.startsWith('ь'))).toBe(false);
    }
  });
  it('measures the longest part between spaces and hyphens', () => {
    expect(longestWord('Ортопед-травматолог вищої категорії')).toBe('травматолог'.length);
    expect(longestWord('')).toBe(0);
  });
});

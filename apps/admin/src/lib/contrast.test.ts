import { describe, expect, it } from 'vitest';
import { contrastRatio, textOn } from './contrast.js';

describe('textOn', () => {
  it.each([
    ['#000000', '#ffffff'],
    ['#0b4f8a', '#ffffff'],
    ['#ffffff', '#000000'],
    ['#facc15', '#000000'],
  ])('on %s the text is %s', (background, text) => {
    expect(textOn(background)).toBe(text);
  });

  it('is readable (WCAG AA) on every colour', () => {
    for (let r = 0; r < 256; r += 15) {
      for (let g = 0; g < 256; g += 15) {
        for (let b = 0; b < 256; b += 15) {
          const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
          expect(contrastRatio(hex, textOn(hex))).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });
});

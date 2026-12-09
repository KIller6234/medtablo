// A1 (LOW): a button that is aria-disabled must stay readable (WCAG 1.4.3 text 4.5:1, 1.4.11 edge
// 3:1). Fading with `opacity` breaks both, so such rules use the muted colour and a dashed edge.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(import.meta.dirname, '..');
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.css') ? [p] : [];
  });

const channel = (v: number): number => {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex: string): number => {
  const n = parseInt(hex.slice(1), 16);
  return (
    0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255)
  );
};
const ratio = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

describe('aria-disabled controls', () => {
  it('and :disabled controls are never faded with opacity', () => {
    const offenders: string[] = [];
    for (const file of walk(SRC)) {
      const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const opacity = /(?:^|[;\s])opacity\s*:\s*([\d.]+)/.exec(body!)?.[1];
        if (
          /aria-disabled|:disabled/.test(selector!) &&
          opacity !== undefined &&
          Number(opacity) < 1
        ) {
          offenders.push(`${file}: ${selector!.trim()}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the muted colour of the disabled style passes AA on the card colour', () => {
    const tokens = readFileSync(join(SRC, 'styles/tokens.css'), 'utf8');
    const get = (name: string) => {
      const raw = new RegExp(`--${name}:\\s*#([0-9a-fA-F]{3,6})\\b`).exec(tokens)![1]!;
      return `#${raw.length === 3 ? [...raw].map((c) => c + c).join('') : raw}`;
    };
    expect(ratio(get('mute'), get('card'))).toBeGreaterThanOrEqual(4.5);
  });
});

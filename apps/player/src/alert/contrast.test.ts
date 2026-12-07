import { readFileSync } from 'node:fs';
import { ALERT_MAP_COLORS } from '@medtablo/shared';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');

const lum = (hex: string): number => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = c.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [
    number,
    number,
    number,
  ];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string): number => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
};
/** The value of `--name` inside the first rule whose selector contains `sel`. */
const tokenOf = (sel: string, name: string): string => {
  const at = css.indexOf(sel);
  const m = new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`).exec(css.slice(at, css.indexOf('}', at)));
  if (!m) throw new Error(`${name} not found in ${sel}`);
  return m[1]!;
};

describe('alert screen contrast (WCAG AA, 4.5:1)', () => {
  it.each([
    ['red', '.alert-screen {'],
    ['yellow', ".alert-screen[data-alert='yellow']"],
  ])('%s: text on background and level plaque', (_n, sel) => {
    const bg = tokenOf(sel, '--a-bg');
    expect(ratio(bg, tokenOf(sel, '--a-fg'))).toBeGreaterThanOrEqual(4.5);
    // the plaque must also hold against the background it sits on
    expect(
      ratio(tokenOf(sel, '--a-plaque-bg'), tokenOf(sel, '--a-plaque-fg')),
    ).toBeGreaterThanOrEqual(4.5);
  });
  it('the pulse veil (white at 12 %) keeps white text on red above 4.5:1', () => {
    const bg = tokenOf('.alert-screen {', '--a-bg');
    const mix = (c: number) => Math.round(c * 0.88 + 255 * 0.12);
    const v = [1, 3, 5].map((i) => mix(parseInt(bg.slice(i, i + 2), 16)));
    const hex = `#${v.map((n) => n.toString(16).padStart(2, '0')).join('')}`;
    expect(ratio(hex, '#ffffff')).toBeGreaterThanOrEqual(4.5);
  });
  it('the clear screen is white on a green of at least 4.5:1', () => {
    expect(ratio(tokenOf('.alert-screen.alert-clear', '--a-bg'), '#ffffff')).toBeGreaterThanOrEqual(
      4.5,
    );
  });
  it('map: the outline holds 3:1 against every fill, the selected outline against the plate, fills differ in lightness', () => {
    const c = ALERT_MAP_COLORS;
    for (const f of [c.R, c.Y, c.N, c.P, c.U, c.plate])
      expect(ratio(c.stroke, f), f).toBeGreaterThanOrEqual(3);
    expect(ratio(c.selected, c.plate)).toBeGreaterThanOrEqual(3);
    expect(ratio(c.R, c.N)).toBeGreaterThanOrEqual(1.5);
    expect(ratio(c.Y, c.N)).toBeGreaterThanOrEqual(1.5);
    expect(ratio(c.R, c.plate)).toBeGreaterThanOrEqual(3);
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Text on the board is read from 5 m: 1.6cqw is 30.7 px at 1080p. Anything smaller must be a named
// service element (docs/A11Y.md, "Board text floor"), never schedule or alarm content.
const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);

interface Size {
  selector: string;
  cqw: number;
}

/** Every `font-size` in cqw (for clamp(), the smallest value) with the selector it belongs to. */
function sizes(): Size[] {
  const out: Size[] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const decl = /font-size:\s*([^;]+);/.exec(m[2]!);
    if (!decl) continue;
    const values = [...decl[1]!.matchAll(/([0-9.]+)cqw/g)].map((v) => Number(v[1]));
    if (values.length === 0) continue;
    out.push({ selector: m[1]!.trim().replace(/\s+/g, ' '), cqw: Math.min(...values) });
  }
  return out;
}

/** Service elements that may stay below the body floor, with their own lower limit. */
const SERVICE: Record<string, number> = {
  '.fs-ctl': 1.3, // the fullscreen button and its hint (docs/A11Y.md)
  '.sound-mark': 1.5,
  '.qdown': 1.5,
  '.offline-badge': 1.5,
  '.amap-nodata': 1.5,
  '.sched thead th.fit': 1.4, // column headings: one line, service text
};
const BODY_FLOOR = 1.56;

describe('board font floor', () => {
  it('finds the declarations (the parser is not silently empty)', () => {
    expect(sizes().length).toBeGreaterThan(30);
  });

  it('no schedule or alarm text is below 1.56cqw', () => {
    const low = sizes().filter((s) => s.cqw < BODY_FLOOR && !(s.selector in SERVICE));
    expect(low).toEqual([]);
  });

  it('service elements keep their own limit', () => {
    for (const s of sizes()) {
      const limit = SERVICE[s.selector];
      if (limit !== undefined) expect(s.cqw, s.selector).toBeGreaterThanOrEqual(limit);
    }
  });

  it('body cells of the schedule never shrink the font: long words break at a syllable instead', () => {
    expect(css).not.toMatch(/\.c-(spec|name)[^{}]*\{[^}]*font-size:\s*clamp/);
    expect(css).not.toMatch(/--bw:|--ch:/);
  });
});

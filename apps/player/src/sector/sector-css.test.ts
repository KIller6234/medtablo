// The "now" row of a sector list is marked with an outline, and the list clips its overflow: an outer outline
// would be cut at the top and sides (seen on the 1920x1080 screenshots), so it must be drawn inside the row.
import { PALETTES, THEME_IDS, contrastRatio, type Palette } from '@medtablo/shared';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./sector.css', import.meta.url), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);

const rules = (): { selectors: string[]; body: string }[] =>
  [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((r) => ({
    selectors: r[1]!.split(',').map((s) => s.trim()),
    body: r[2]!,
  }));

const PALETTE_KEY: Record<string, keyof Palette> = {
  head: 'head',
  text: 'text',
  'today-head': 'todayHead',
  mute: 'mute',
};

describe('sector.css', () => {
  it('draws the outline of the current row inside the row, in every rule that marks the current row', () => {
    const marked = rules().filter((r) => r.selectors.some((s) => /\.is-now\b/.test(s)));
    expect(marked.length).toBeGreaterThan(0);
    for (const r of marked) {
      if (!/outline:/.test(r.body)) continue;
      expect(r.body, r.selectors.join(', ')).toMatch(/outline-offset:\s*-/);
    }
    const rule = marked.find((r) => r.selectors.includes('.culture-li.is-now'));
    expect(rule?.selectors).toEqual(
      expect.arrayContaining(['.edu-li.is-now', '.sport-li.is-now', '.culture-li.is-now']),
    );
    expect(rule!.body).toMatch(/outline:/);
    expect(rule!.body).toMatch(/outline-offset:\s*-/);
  });

  it('keeps the progress fill at 3:1 or more against its track in every theme (WCAG 1.4.11)', () => {
    const track = rules().find((r) => r.selectors.includes('.edu-bar'));
    const fill = rules().find((r) => r.selectors.includes('.edu-bar-fill'));
    const trackVar = /background:\s*var\(--([a-z-]+)\)/.exec(track!.body)?.[1] ?? '';
    const fillVar = /background:\s*var\(--([a-z-]+)\)/.exec(fill!.body)?.[1] ?? '';
    expect(PALETTE_KEY[fillVar], `unknown fill variable --${fillVar}`).toBeDefined();
    expect(trackVar).toBe('th');
    for (const id of THEME_IDS) {
      const p = PALETTES[id];
      expect(contrastRatio(p[PALETTE_KEY[fillVar]!], p.th), id).toBeGreaterThanOrEqual(3);
    }
  });
});

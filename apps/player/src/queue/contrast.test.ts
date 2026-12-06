import { PALETTES, THEME_IDS, contrastRatio } from '@medtablo/shared';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('queue colours (WCAG AA) in every theme', () => {
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  const block = css.slice(css.indexOf('/* Queue calls (7.2)'));
  it('uses only the palette pairs that are checked', () => {
    expect(block).toMatch(
      /\.qstrip \{[^}]*background: var\(--today-head\);[^}]*color: var\(--today-head-text\)/,
    );
    expect(block).toMatch(
      /\.qchip \{[^}]*background: var\(--head\);[^}]*color: var\(--head-text\)/,
    );
    expect(block).toMatch(
      /\.qbadge \{[^}]*background: var\(--head\);[^}]*color: var\(--head-text\)/,
    );
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,6}/);
  });
  it.each(THEME_IDS)('%s: strip and plates >= 4.5:1', (id) => {
    const p = PALETTES[id];
    expect(contrastRatio(p.todayHeadText, p.todayHead)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(p.headText, p.head)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('queue sizes and cues', () => {
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  const cqw = (rule: string, prop: string) =>
    Number(new RegExp(`${rule} \\{[^}]*?${prop}: ([0-9.]+)cqw`).exec(css)?.[1]);
  it('the row badge text is at least 1.6cqw (30 px at 1920)', () => {
    expect(cqw('\\.qbadge', 'font-size')).toBeGreaterThanOrEqual(1.6);
  });
  it('the strip is capped at 22 % of the stage height', () => {
    expect(cqw('\\.qstrip', 'max-height')).toBeLessThanOrEqual(0.22 * 56.25);
  });
  it('reduced motion keeps a static outline for a new call', () => {
    expect(css).toMatch(/\.qchip\.fresh \{\s*animation: none;\s*outline:/);
  });
});

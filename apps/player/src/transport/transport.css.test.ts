import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./transport.css', import.meta.url), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);

/** The width of column n of the table (the rule that names both its th and its td). */
const widthOf = (n: number): number => {
  const m = new RegExp(
    `\\.transport-table th:nth-child\\(${n}\\),\\s*\\.transport-table td:nth-child\\(${n}\\)\\s*\\{[^}]*width:\\s*(\\d+)%`,
  ).exec(css);
  return Number(m?.[1] ?? NaN);
};
const clampOf = (selector: string): number => {
  const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((r) =>
    r[1]!.split(',').some((s) => s.trim() === selector),
  );
  const last = rules.filter((r) => /-webkit-line-clamp:\s*\d+/.test(r[2]!)).at(-1);
  return Number(/-webkit-line-clamp:\s*(\d+)/.exec(last?.[2] ?? '')?.[1] ?? 0);
};

describe('the columns of the departures table', () => {
  it('add up to the whole width', () => {
    const w = [1, 2, 3, 4, 5].map(widthOf);
    expect(w.every((x) => x > 0)).toBe(true);
    expect(w.reduce((a, b) => a + b, 0)).toBe(100);
  });

  it('give the route the room it needs, and the platform (a short value) no more than its header', () => {
    expect(widthOf(2)).toBeGreaterThanOrEqual(26);
    // "Платформа" in the header must fit in ~13 %, a single digit does not need more
    expect(widthOf(4)).toBe(13);
  });

  it('a route name and a carrier may wrap to two lines before they are cut', () => {
    expect(clampOf('.transport-route')).toBeGreaterThanOrEqual(2);
    expect(clampOf('.transport-carrier')).toBeGreaterThanOrEqual(2);
  });
});

describe('the all-stops table', () => {
  it('lets a note use up to three lines, more than the board cell', () => {
    expect(clampOf('.transport-table .transport-note')).toBe(3);
    expect(clampOf('.transport-note')).toBe(2);
  });
});

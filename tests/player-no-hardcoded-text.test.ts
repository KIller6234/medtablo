import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Board texts live in packages/shared/locales (skill i18n): no Cyrillic string in player code.
const dir = fileURLToPath(new URL('../apps/player/src/', import.meta.url));
const walk = (d: string): string[] =>
  readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)],
  );

describe('no hard-coded board text', () => {
  it('has no Cyrillic literal in player sources outside tests (comments are fine)', () => {
    const files = walk(dir).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
    const code = (f: string) => readFileSync(f, 'utf8').replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, '');
    expect(files.filter((f) => /[А-Яа-яІіЇїЄє]/.test(code(f)))).toEqual([]);
  });
});

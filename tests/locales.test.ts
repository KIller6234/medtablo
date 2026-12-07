import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILTIN_STRINGS, STRING_GROUPS } from '@medtablo/shared';
import { describe, expect, it } from 'vitest';

const LOCALES = fileURLToPath(new URL('../packages/shared/locales/', import.meta.url));
const readGroup = (code: string, group: string) =>
  JSON.parse(readFileSync(join(LOCALES, code, `${group}.json`), 'utf8')) as Record<string, string>;

describe('locales/<code>/*.json match the built-in catalogue', () => {
  it.each(['uk', 'en'])('%s: files are exactly the groups, keys exactly the group keys', (code) => {
    const files = readdirSync(join(LOCALES, code))
      .filter((f) => f.endsWith('.json'))
      .sort();
    expect(files).toEqual(
      Object.keys(STRING_GROUPS)
        .sort()
        .map((g) => `${g}.json`),
    );
    const merged: Record<string, string> = {};
    for (const [group, keys] of Object.entries(STRING_GROUPS)) {
      const file = readGroup(code, group);
      expect(Object.keys(file).sort(), `${code}/${group}`).toEqual([...keys].sort());
      Object.assign(merged, file);
    }
    expect(merged).toEqual(BUILTIN_STRINGS[code as 'uk' | 'en']);
  });
});

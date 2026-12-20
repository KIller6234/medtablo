// Translator package (task R1.14): `npm run i18n:pack` writes `locales/` from the dictionaries the
// applications really use. The applications do not read `locales/`. Format: docs/TRANSLATORS.md.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { languagesText } from '../apps/admin/src/features/languages/messages.js';
import { uk as cabinetMain } from '../apps/admin/src/i18n/uk.js';
import { s as branding } from '../apps/superadmin/src/features/branding/strings.js';
import { uk as superadminMain } from '../apps/superadmin/src/i18n/uk.js';
import { buildLocaleFiles } from '../packages/shared/src/index.js';

export function flatten(node: object, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(node)) {
    const key = `${prefix}${name}`;
    if (typeof value === 'string') out[key] = value;
    else if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      Object.assign(out, flatten(value, `${key}.`));
    } else throw new Error(`Not a string: ${key}`);
  }
  return out;
}

// Two dictionaries live next to their lazily loaded features; in the package they get a key prefix.
const cabinet = { ...cabinetMain, languagesTab: languagesText };
const superadmin = { ...superadminMain, branding };

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/**
 * `previous` returns the current content of a package file, so that delivered cabinet and
 * superadmin translations survive a regeneration. `outdated`: translated, but the Ukrainian
 * source has changed since. `dropped`: translated keys that no longer exist.
 */
export function buildPack(previous: (path: string) => string | undefined) {
  const files: Record<string, string> = {};
  const outdated: string[] = [];
  const dropped: string[] = [];
  const read = (path: string): Record<string, string> =>
    JSON.parse(previous(path) ?? '{}') as Record<string, string>;

  // Board: the folder format of the language import, without language.json (see TRANSLATORS.md).
  for (const code of ['uk', 'en']) {
    for (const [path, text] of Object.entries(buildLocaleFiles(code, code, {}))) {
      if (path.endsWith('/language.json')) continue;
      files[path.replace('locales/', 'locales/board/')] = text;
    }
  }

  for (const [app, dictionary] of Object.entries({ cabinet, superadmin })) {
    const source = flatten(dictionary);
    const oldSource = read(`locales/${app}/uk.json`);
    const oldEn = read(`locales/${app}/en.json`);
    const en: Record<string, string> = {};
    for (const [key, value] of Object.entries(source)) {
      en[key] = oldEn[key] ?? '';
      if (en[key] !== '' && oldSource[key] !== undefined && oldSource[key] !== value) {
        outdated.push(`${app}: ${key}`);
      }
    }
    for (const [key, value] of Object.entries(oldEn)) {
      if (value !== '' && !Object.hasOwn(source, key)) dropped.push(`${app}: ${key}`);
    }
    files[`locales/${app}/uk.json`] = json(source);
    files[`locales/${app}/en.json`] = json(en);
  }
  return { files, outdated, dropped };
}

function main(): void {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const { files, outdated, dropped } = buildPack((path) => {
    const full = join(root, path);
    return existsSync(full) ? readFileSync(full, 'utf8') : undefined;
  });
  for (const [path, text] of Object.entries(files)) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
    const values = Object.values(JSON.parse(text) as Record<string, string>);
    const todo = values.filter((v) => v === '').length;
    process.stdout.write(`${path}: ${values.length} strings, ${todo} to translate\n`);
  }
  if (outdated.length > 0) {
    process.stdout.write(`Ukrainian source changed, check en:\n  ${outdated.join('\n  ')}\n`);
  }
  if (dropped.length > 0) {
    process.stdout.write(`Removed keys with a translation:\n  ${dropped.join('\n  ')}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();

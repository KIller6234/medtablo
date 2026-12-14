import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  expect,
  request,
  test,
  type APIRequestContext,
  type Browser,
  type Locator,
  type Page,
} from '@playwright/test';
import argon2 from 'argon2';
import { unzipSync } from 'fflate';
import { STRING_GROUPS, STRING_KEYS } from '@medtablo/shared';
import { createPrisma } from '../apps/server/src/db.js';
import { DEMO_ORG_ID } from '../apps/server/src/seed.js';
import { loginGate } from './support/login-gate.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';
import { craftZip, zerosDeflate, type CraftEntry } from './support/zip-craft.js';

// Task 4.3c, independent check (test-engineer): hostile archives through the real admin UI, the
// preview-to-commit binding between two admins, roles, and the rate limits against a real server.
test.use({ trace: 'off' });

const adminUrl = () => process.env.E2E_ADMIN_URL!;
const cabinetUrl = () => process.env.E2E_CABINET_URL!;
const db = () => createPrisma(process.env.E2E_DATABASE_URL!);
const PASSWORD = 'e2e-Hostile-Password-12345';
const USERS = {
  b: 'h-admin-b',
  rl: 'h-admin-rl',
  editor: 'h-editor',
  viewer: 'h-viewer',
} as const;
const CODES = ['cs', 'px', 'fx', 'bd', 'rl', 'ca', 'ct'];
type State = Awaited<ReturnType<APIRequestContext['storageState']>>;
const states: Record<string, State> = {};

const upload = (name: string, buffer: Buffer) => ({ name, mimeType: 'application/zip', buffer });
const BOARD_OK = { doctor: 'Fach', name: 'Name', cab: 'Zimmer' };

/** One login per user through the API; the login route allows 10 a minute per IP for the whole suite. */
async function signIn(login: string, password: string): Promise<State> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const api = await request.newContext({ baseURL: adminUrl() });
    try {
      await loginGate();
      const res = await api.post('/api/auth/login', { data: { login, password } });
      if (res.status() === 200) return await api.storageState();
      if (res.status() !== 429) throw new Error(`login ${login}: ${res.status()}`);
    } finally {
      await api.dispose();
    }
    await new Promise((r) => setTimeout(r, 10_000));
  }
  throw new Error(`login ${login}: still rate limited`);
}

const api = (state: State | undefined) =>
  request.newContext({
    baseURL: adminUrl(),
    ...(state ? { storageState: state } : {}),
    extraHTTPHeaders: { Origin: adminUrl() },
  });

async function clean() {
  const d = db();
  try {
    await d.language.deleteMany({ where: { organizationId: DEMO_ORG_ID, code: { in: CODES } } });
    await d.user.deleteMany({ where: { login: { in: Object.values(USERS) } } });
    await d.language.updateMany({
      where: { organizationId: DEMO_ORG_ID, code: { in: ['en', 'uk'] } },
      data: { strings: {} },
    });
  } finally {
    await d.$disconnect();
  }
}

test.beforeAll(async () => {
  await clean();
  const d = db();
  try {
    const passwordHash = await argon2.hash(PASSWORD);
    await d.user.createMany({
      data: [
        { login: USERS.b, name: 'b', role: 'admin' as const },
        { login: USERS.rl, name: 'rl', role: 'admin' as const },
        { login: USERS.editor, name: 'editor', role: 'editor' as const },
        { login: USERS.viewer, name: 'viewer', role: 'viewer' as const },
      ].map((u) => ({ organizationId: DEMO_ORG_ID, passwordHash, ...u })),
    });
  } finally {
    await d.$disconnect();
  }
  states.admin = await signIn(ADMIN_LOGIN, ADMIN_PASSWORD);
  for (const [k, login] of Object.entries(USERS)) states[k] = await signIn(login, PASSWORD);
});
test.afterAll(clean);

async function adminPage(browser: Browser, state: State = states.admin!): Promise<Page> {
  const ctx = await browser.newContext({ locale: 'uk-UA', storageState: state });
  const page = await ctx.newPage();
  await page.goto(`${cabinetUrl()}#/languages`);
  await expect(page.getByRole('heading', { level: 1, name: 'Мови' })).toBeVisible();
  return page;
}

async function openImport(page: Page): Promise<{ dialog: Locator; file: Locator }> {
  await page.getByRole('button', { name: 'Імпорт з архіву' }).click();
  const dialog = page.getByRole('dialog', { name: 'Імпорт мови з архіву' });
  return { dialog, file: dialog.locator('input[type="file"]') };
}

async function strings(code: string): Promise<Record<string, string>> {
  const d = db();
  try {
    const row = await d.language.findFirst({ where: { organizationId: DEMO_ORG_ID, code } });
    return (row?.strings ?? {}) as Record<string, string>;
  } finally {
    await d.$disconnect();
  }
}

test('export of a custom language: names, valid JSON, every key; the round trip changes nothing', async ({
  browser,
}) => {
  const a = await api(states.admin);
  expect((await a.post('/api/languages', { data: { code: 'cs', name: 'Čeština' } })).status()).toBe(
    201,
  );
  expect(
    (
      await a.patch('/api/languages/cs/strings', {
        data: { strings: { doctor: 'Lékař', cab: 'Ordinace', day1: 'Po' } },
      })
    ).status(),
  ).toBe(200);
  const page = await adminPage(browser);
  const row = page.locator('li[data-code="cs"]');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    row.getByRole('button', { name: /Експорт: мова «Čeština»/ }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('cs.zip');
  const bytes = new Uint8Array(await readFile((await download.path())!));
  const entries = unzipSync(bytes);
  expect(Object.keys(entries).sort()).toEqual([
    'locales/cs/alert.json',
    'locales/cs/board.json',
    'locales/cs/language.json',
    'locales/cs/system.json',
  ]);
  const all: Record<string, string> = {};
  for (const group of Object.keys(STRING_GROUPS)) {
    const text = new TextDecoder().decode(entries[`locales/cs/${group}.json`]);
    const obj = JSON.parse(text) as Record<string, string>; // valid JSON or the test throws
    expect(Object.keys(obj).sort()).toEqual(
      [...STRING_GROUPS[group as keyof typeof STRING_GROUPS]].sort(),
    );
    Object.assign(all, obj);
  }
  expect(Object.keys(all).sort()).toEqual([...STRING_KEYS].sort());
  expect(all.doctor).toBe('Lékař');
  expect(all.cab).toBe('Ordinace');
  expect(all.name).toBe(''); // untranslated stays an empty template cell
  expect(JSON.parse(new TextDecoder().decode(entries['locales/cs/language.json']))).toEqual({
    code: 'cs',
    name: 'Čeština',
  });

  const { dialog, file } = await openImport(page);
  await file.setInputFiles(upload('cs.zip', Buffer.from(await readFile((await download.path())!))));
  await expect(dialog.getByText('Змінюється: 0')).toBeVisible();
  await expect(dialog.getByText('Додається: 0')).toBeVisible();
  // The export lists every key (untranslated ones as ""), and every listed key stays as it is.
  await expect(dialog.getByText(`Без змін: ${STRING_KEYS.length}`)).toBeVisible();
  await dialog.getByRole('radio', { name: /Замінити/ }).check();
  await expect(dialog.getByText('Очищується: 0')).toBeVisible();
  await dialog.getByRole('button', { name: 'Імпортувати' }).click();
  await expect(page.getByText(/Мову «Čeština» не змінено/).first()).toBeVisible();
  expect(await strings('cs')).toEqual({ doctor: 'Lékař', cab: 'Ordinace', day1: 'Po' });
  await a.dispose();
  await page.context().close();
});

interface Case {
  title: string;
  zip: Buffer | { name: string; buffer: Buffer };
  /** Text that must appear in the dialog (alert or error table). */
  text: string | RegExp;
  /** Maximum milliseconds until the answer appears. */
  within?: number;
}

const big = (n: number) => randomBytes(n).toString('base64').slice(0, n);
const e = (name: string, data: Buffer | string = '{}', extra: Partial<CraftEntry> = {}) =>
  ({ name, data: Buffer.from(data), ...extra }) as CraftEntry;
const manyUnknown = (n: number) =>
  Array.from({ length: n }, (_, i) => e(`locales/de/extra${i}.json`, '{}'));
const goodDe = [
  e('locales/de/board.json', JSON.stringify(BOARD_OK)),
  e('locales/de/language.json', JSON.stringify({ code: 'de', name: 'Deutsch' })),
];

const CASES: Case[] = [
  {
    title: 'compression bomb (60 KB of zeros)',
    zip: craftZip([e('locales/de/board.json', Buffer.alloc(60_000))]),
    text: 'підозріло сильно стиснутий',
  },
  {
    title: '25 entries',
    zip: craftZip([...goodDe, ...manyUnknown(23)]),
    text: 'забагато файлів',
  },
  {
    title: '65 KiB entry',
    zip: craftZip([e('locales/de/board.json', big(65 * 1024), { method: 8 })]),
    text: 'завеликий',
  },
  {
    title: '../evil.json',
    zip: craftZip([...goodDe, e('../evil.json')]),
    text: 'Небезпечний шлях',
  },
  {
    title: 'absolute path',
    zip: craftZip([e('/locales/de/board.json', '{}')]),
    text: 'Небезпечний шлях',
  },
  {
    title: 'drive letter path',
    zip: craftZip([e('C:/locales/de/board.json', '{}')]),
    text: 'Небезпечний шлях',
  },
  {
    title: 'backslash name',
    zip: craftZip([e('locales\\de\\board.json', '{}')]),
    text: 'Небезпечний шлях',
  },
  {
    title: 'duplicate names',
    zip: craftZip([e('locales/de/board.json', '{}'), e('locales/de/board.json', '{}')]),
    text: 'два файли з однаковою назвою',
  },
  {
    title: 'entry named __proto__',
    zip: craftZip([e('__proto__', '{}'), ...goodDe]),
    text: 'незвичну будову',
  },
  {
    title: 'folder __proto__',
    zip: craftZip([e('locales/__proto__/board.json', '{"doctor":"x"}')]),
    text: 'Назва папки має дорівнювати коду мови',
  },
  {
    title: 'wrong folder name pt-br',
    zip: craftZip([e('locales/pt-br/board.json', '{"doctor":"x"}')]),
    text: 'Назва папки має дорівнювати коду мови',
  },
  {
    title: 'folder differing by case (DE and de)',
    zip: craftZip([e('locales/DE/board.json', '{}'), e('locales/de/board.json', '{}')]),
    text: /Назва папки|кілька мов/,
  },
  {
    title: 'two languages',
    zip: craftZip([e('locales/de/board.json', '{}'), e('locales/fr/board.json', '{}')]),
    text: 'кілька мов',
  },
  {
    title: 'import into uk',
    zip: craftZip([e('locales/uk/board.json', '{"doctor":"x"}')]),
    text: 'Українська — вихідна мова',
  },
  {
    title: 'non-zip bytes renamed .zip',
    zip: Buffer.from('this is not a zip archive at all, sorry'),
    text: 'не схожий на zip',
  },
  {
    title: 'empty file',
    zip: Buffer.alloc(0),
    text: /не схожий на zip|не відкривається|не архів/,
  },
  {
    title: '5 MB file',
    zip: Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), randomBytes(5 * 1024 * 1024)]),
    text: 'Файл архіву завеликий',
  },
  {
    title: 'corrupt central directory',
    zip: craftZip(goodDe, { corruptCentralDirectory: true }),
    text: /не схожий на zip|незвичну будову|не відкривається/,
  },
  {
    title: 'truncated archive (no end record)',
    zip: craftZip(goodDe, { truncateTo: 100 }),
    text: /не схожий на zip|незвичну будову|не відкривається/,
  },
  {
    title: 'lying header: declared 64000, stream inflates to 72 MB',
    zip: (() => {
      const packed = zerosDeflate(72_000_000);
      expect(packed.length).toBeLessThan(80_000);
      return craftZip([{ name: 'locales/de/board.json', packed, declaredSize: 64_000 }]);
    })(),
    text: 'Архів пошкоджений',
    within: 4000,
  },
  {
    title: 'lying header: declared 10, real 2000',
    zip: craftZip([e('locales/de/board.json', 'x'.repeat(2000), { declaredSize: 10 })]),
    text: /Архів пошкоджений|підозріло/,
    within: 4000,
  },
  {
    title: 'lying header: declared 5000, real 10',
    zip: craftZip([e('locales/de/board.json', '{}', { declaredSize: 5000 })]),
    text: /Архів пошкоджений|підозріло/,
    within: 4000,
  },
  {
    title: 'stored entry with a lying size',
    zip: craftZip([e('locales/de/board.json', '{"doctor":"x"}', { method: 0, declaredSize: 3 })]),
    text: /Архів пошкоджений|підозріло/,
    within: 4000,
  },
];

test('hostile archives: a friendly answer for each, never a 5xx or a hang, nothing is created', async ({
  browser,
}) => {
  const page = await adminPage(browser);
  const serverErrors: string[] = [];
  const posted: string[] = [];
  page.on('response', (r) => {
    if (r.url().includes('/api/') && r.status() >= 500)
      serverErrors.push(`${r.status()} ${r.url()}`);
    if (r.url().includes('/api/languages/import')) posted.push(`${r.status()} ${r.url()}`);
  });
  const timings: string[] = [];
  for (const c of CASES) {
    const { dialog, file } = await openImport(page);
    const t0 = Date.now();
    const z =
      'buffer' in c.zip && 'name' in c.zip ? c.zip : { name: 'x.zip', buffer: c.zip as Buffer };
    await file.setInputFiles(upload(z.name, z.buffer));
    await expect(dialog, c.title).toContainText(c.text, { timeout: c.within ?? 10_000 });
    const ms = Date.now() - t0;
    timings.push(`${c.title}: ${ms} ms`);
    if (c.within) expect(ms, c.title).toBeLessThan(c.within);
    // The commit button never works for an archive with errors.
    await expect(dialog.getByRole('button', { name: 'Імпортувати' }), c.title).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
  console.log(timings.join('\n'));
  expect(serverErrors).toEqual([]);
  // Cases that stop in the browser never reach the server; the ones that did got a 200.
  expect(posted.every((p) => p.startsWith('200 '))).toBe(true);
  const d = db();
  try {
    const codes = (await d.language.findMany({ where: { organizationId: DEMO_ORG_ID } })).map(
      (l) => l.code,
    );
    expect(codes.filter((c) => ['de', 'fr', 'pt-BR', 'px', 'fx'].includes(c))).toEqual([]);
  } finally {
    await d.$disconnect();
  }
  await page.context().close();
});

test('harmless oddities pass: 13 and 24 entries, a __proto__ key, a case-different file name, a Finder zip', async ({
  browser,
}) => {
  const page = await adminPage(browser);
  const serverErrors: string[] = [];
  page.on('response', (r) => {
    if (r.url().includes('/api/') && r.status() >= 500)
      serverErrors.push(`${r.status()} ${r.url()}`);
  });
  const ok: { title: string; zip: Buffer; preview: RegExp }[] = [
    {
      title: '13 entries',
      zip: craftZip([...goodDe, ...manyUnknown(9)]),
      preview: /Нова мова: de/,
    },
    {
      title: '24 entries',
      zip: craftZip([...goodDe, ...manyUnknown(22)]),
      preview: /Нова мова: de/,
    },
    {
      title: 'file name differing by case',
      zip: craftZip([...goodDe, e('locales/de/Board.json', '{"doctor":"other"}')]),
      preview: /Нова мова: de/,
    },
  ];
  for (const c of ok) {
    const { dialog, file } = await openImport(page);
    await file.setInputFiles(upload('x.zip', c.zip));
    await expect(dialog, c.title).toContainText(c.preview);
    await expect(dialog.getByText('Додається: 3'), c.title).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Імпортувати' }), c.title).not.toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await page.keyboard.press('Escape');
  }

  // A `__proto__` key inside a file: reported as unknown, never stored; commit works.
  {
    const { dialog, file } = await openImport(page);
    await file.setInputFiles(
      upload(
        'proto.zip',
        craftZip([
          e('locales/px/board.json', '{"__proto__": {"polluted": "yes"}, "doctor": "Px"}'),
          e('locales/px/language.json', JSON.stringify({ code: 'px', name: 'Proto' })),
        ]),
      ),
    );
    await expect(dialog.getByText('Нова мова: px')).toBeVisible();
    await expect(dialog.getByText('Додається: 1')).toBeVisible();
    await expect(dialog.getByRole('table', { name: /Пропущено/ })).toContainText('Невідомий рядок');
    await dialog.getByRole('button', { name: 'Імпортувати' }).click();
    await expect(dialog).toBeHidden();
    expect(await strings('px')).toEqual({ doctor: 'Px' });
    const a = await api(states.admin);
    const res = await a.get('/api/languages/px/strings');
    expect(res.status()).toBe(200);
    expect(Object.keys(((await res.json()) as { own: object }).own)).toEqual(['doctor']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    await a.dispose();
  }

  // A Finder-style zip: directory entries, __MACOSX/ and ._* files (binary, not UTF-8) must not block.
  for (const binary of [false]) {
    const appleDouble = Buffer.from(
      binary
        ? [0x00, 0x05, 0x16, 0x07, 0x00, 0x02, 0x00, 0x00, 0xff, 0xfe, 0xc0, 0x80, 0x00, 0x01]
        : [0x00, 0x05, 0x16, 0x07, 0x00, 0x02, 0x00, 0x00, 0x4d, 0x61, 0x63],
    );
    const dir = (name: string): CraftEntry => ({ name, data: Buffer.alloc(0), method: 0 });
    const finder = craftZip([
      dir('locales/'),
      dir('locales/fx/'),
      e('locales/fx/board.json', JSON.stringify({ doctor: 'Fx', name: 'Nm' })),
      e('locales/fx/language.json', JSON.stringify({ code: 'fx', name: 'Finder' })),
      dir('__MACOSX/'),
      dir('__MACOSX/locales/'),
      dir('__MACOSX/locales/fx/'),
      { name: '__MACOSX/locales/fx/._board.json', data: appleDouble },
      { name: '__MACOSX/locales/fx/._language.json', data: appleDouble },
      { name: '__MACOSX/locales/._fx', data: appleDouble },
      { name: '.DS_Store', data: appleDouble },
      { name: 'locales/._fx', data: appleDouble },
    ]);
    const { dialog, file } = await openImport(page);
    await file.setInputFiles(upload('finder.zip', finder));
    await expect(dialog.getByText('Нова мова: fx'), `binary=${binary}`).toBeVisible();
    await expect(dialog.getByText('Додається: 2')).toBeVisible();
    if (binary) {
      await dialog.getByRole('button', { name: 'Імпортувати' }).click();
      await expect(dialog).toBeHidden();
      expect(await strings('fx')).toEqual({ doctor: 'Fx', name: 'Nm' });
    } else {
      await page.keyboard.press('Escape');
    }
  }
  expect(serverErrors).toEqual([]);
  await page.context().close();
});

test('a Finder zip with real binary AppleDouble (._*) and .DS_Store entries is accepted', async ({
  browser,
}) => {
  const page = await adminPage(browser);
  const binary = Buffer.from([
    0x00, 0x05, 0x16, 0x07, 0x00, 0x02, 0x00, 0x00, 0xff, 0xfe, 0xc0, 0x80,
  ]);
  const dsStore = Buffer.concat([Buffer.from([0, 0, 0, 1]), Buffer.from('Bud1'), randomBytes(64)]);
  const dir = (name: string): CraftEntry => ({ name, data: Buffer.alloc(0), method: 0 });
  const finder = craftZip([
    dir('locales/'),
    dir('locales/fx/'),
    e('locales/fx/board.json', JSON.stringify({ doctor: 'Fx', name: 'Nm' })),
    e('locales/fx/language.json', JSON.stringify({ code: 'fx', name: 'Finder' })),
    dir('__MACOSX/'),
    dir('__MACOSX/locales/fx/'),
    { name: '__MACOSX/locales/fx/._board.json', data: binary },
    { name: '__MACOSX/locales/fx/._language.json', data: binary },
    { name: '.DS_Store', data: dsStore },
  ]);
  const { dialog, file } = await openImport(page);
  await file.setInputFiles(upload('finder.zip', finder));
  await expect(dialog.getByText('Нова мова: fx')).toBeVisible();
  await expect(dialog.getByText('Додається: 2')).toBeVisible();
  await dialog.getByRole('button', { name: 'Імпортувати' }).click();
  await expect(dialog).toBeHidden();
  expect(await strings('fx')).toEqual({ doctor: 'Fx', name: 'Nm' });
  await page.context().close();
});

test('a zip of the en defaults stores no overrides', async ({ browser }) => {
  const page = await adminPage(browser);
  const row = page.locator('li[data-code="en"]');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    row.getByRole('button', { name: /Експорт: мова/ }).click(),
  ]);
  const { dialog, file } = await openImport(page);
  await file.setInputFiles(upload('en.zip', Buffer.from(await readFile((await download.path())!))));
  await expect(dialog.getByText(/Мова: English \(en\)|Така мова вже є/).first()).toBeVisible();
  await expect(dialog.getByText('Додається: 0')).toBeVisible();
  await expect(dialog.getByText('Змінюється: 0')).toBeVisible();
  await dialog.getByRole('button', { name: 'Імпортувати' }).click();
  await expect(dialog).toBeHidden();
  expect(await strings('en')).toEqual({});
  await page.context().close();
});

test('preview-to-commit binding: another admin edits the language in between -> 409, nothing written', async ({
  browser,
}) => {
  const a = await api(states.admin);
  const b = await api(states.b);
  expect((await a.post('/api/languages', { data: { code: 'bd', name: 'Bidi' } })).status()).toBe(
    201,
  );
  expect(
    (
      await a.patch('/api/languages/bd/strings', {
        data: { strings: { doctor: 'D1', name: 'N1', cab: 'C1' } },
      })
    ).status(),
  ).toBe(200);
  const zip = craftZip([
    e('locales/bd/board.json', JSON.stringify({ doctor: 'D1x' })),
    e('locales/bd/language.json', JSON.stringify({ code: 'bd', name: 'Bidi' })),
  ]);
  const body = (mode: string, expectCounts?: object) => ({
    files: {
      'locales/bd/board.json': '{"doctor":"D1x"}',
      'locales/bd/language.json': '{"code":"bd","name":"Bidi"}',
    },
    mode,
    ...(expectCounts ? { expect: expectCounts } : {}),
  });

  // API level: the confirmed counts of a replace preview, then B adds one more key.
  const pv = await a.post('/api/languages/import/preview', { data: body('replace') });
  const p = (await pv.json()) as { cleared: number; changed: number; added: number };
  expect(p).toMatchObject({ cleared: 2, changed: 1, added: 0 });
  expect(
    (await b.patch('/api/languages/bd/strings', { data: { strings: { floorCol: 'F' } } })).status(),
  ).toBe(200);
  const before = await strings('bd');
  const stale = await a.post('/api/languages/import/commit', {
    data: body('replace', { added: p.added, changed: p.changed, cleared: p.cleared }),
  });
  expect(stale.status()).toBe(409);
  expect(((await stale.json()) as { error: { code: string } }).error.code).toBe('import_changed');
  expect(await strings('bd')).toEqual(before);

  // UI level: the dialog goes back to a fresh preview and asks again.
  const page = await adminPage(browser);
  const { dialog, file } = await openImport(page);
  await file.setInputFiles(upload('bd.zip', zip));
  await dialog.getByRole('radio', { name: /Замінити/ }).check();
  await expect(dialog.getByText('Очищується: 3')).toBeVisible();
  await dialog.getByRole('checkbox', { name: /Розумію/ }).check();
  expect(
    (await b.patch('/api/languages/bd/strings', { data: { strings: { day2: 'Z' } } })).status(),
  ).toBe(200);
  const snapshot = await strings('bd');
  await dialog.getByRole('button', { name: 'Імпортувати' }).click();
  await expect(dialog.getByText(/Мова змінилася після перевірки/)).toBeVisible();
  await expect(dialog.getByText('Очищується: 4')).toBeVisible();
  await expect(dialog).toBeVisible();
  expect(await strings('bd')).toEqual(snapshot); // nothing written
  // The stale confirmation is gone: the user must confirm the new numbers.
  await expect(dialog.getByRole('button', { name: 'Імпортувати' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await dialog.getByRole('checkbox', { name: /Розумію/ }).check();
  await dialog.getByRole('button', { name: 'Імпортувати' }).click();
  await expect(dialog).toBeHidden();
  expect(await strings('bd')).toEqual({ doctor: 'D1x' });
  await page.context().close();
  await a.dispose();
  await b.dispose();
});

test('editor and viewer: no import/export buttons; the server answers 403 to import', async ({
  browser,
}) => {
  for (const role of ['editor', 'viewer'] as const) {
    const page = await adminPage(browser, states[role]);
    await expect(page.getByRole('button', { name: 'Імпорт з архіву' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Експорт/ })).toHaveCount(0);
    await page.context().close();
    const c = await api(states[role]);
    const files = { 'locales/ca/board.json': '{"doctor":"x"}' };
    for (const route of ['preview', 'commit']) {
      const res = await c.post(`/api/languages/import/${route}`, {
        data: { files, mode: 'merge' },
      });
      expect(res.status(), `${role} ${route}`).toBe(403);
    }
    // The export of strings is a read like GET /strings: every signed-in role may call it.
    const exp = await c.get('/api/languages/en/export');
    test.info().annotations.push({ type: `export as ${role}`, description: String(exp.status()) });
    await c.dispose();
  }
  const d = db();
  try {
    expect(await d.language.count({ where: { organizationId: DEMO_ORG_ID, code: 'ca' } })).toBe(0);
  } finally {
    await d.$disconnect();
  }
  const anon = await api(undefined);
  expect(
    (
      await anon.post('/api/languages/import/commit', { data: { files: {}, mode: 'merge' } })
    ).status(),
  ).toBe(401);
  await anon.dispose();
});

test('the API itself refuses hostile bodies (the browser checks are not the only line of defence)', async () => {
  // Its own user: the import limiters are per user and the UI tests above spent the admin's minute.
  const a = await api(states.b);
  const ok = { 'locales/ct/board.json': '{"doctor":"x"}' };
  const post = (route: string, data: object) => a.post(`/api/languages/import/${route}`, { data });
  for (const [title, files] of Object.entries({
    traversal: { ...ok, '../evil.json': '{}' },
    'traversal inside': { 'locales/../ct/board.json': '{"doctor":"x"}' },
    absolute: { '/locales/ct/board.json': '{"doctor":"x"}' },
    backslash: { 'locales\\ct\\board.json': '{"doctor":"x"}' },
    'folder __proto__': { 'locales/__proto__/board.json': '{"doctor":"x"}' },
    'folder pt-br': { 'locales/pt-br/board.json': '{"doctor":"x"}' },
    uk: { 'locales/uk/board.json': '{"doctor":"x"}' },
  })) {
    const pv = await post('preview', { files, mode: 'merge' });
    expect(pv.status(), title).toBe(200);
    expect(((await pv.json()) as { errors: unknown[] }).errors.length, title).toBeGreaterThan(0);
    const cm = await post('commit', { files, mode: 'merge', name: 'Ct' });
    expect(cm.status(), title).toBe(400);
    expect(((await cm.json()) as { error: { code: string } }).error.code, title).toBe(
      'invalid_import',
    );
  }
  // 25 files (limit 24): schema refusal, not a 500.
  const many = Object.fromEntries(
    Array.from({ length: 25 }, (_, i) => [`locales/ct/f${i}.json`, '{}']),
  );
  expect((await post('commit', { files: many, mode: 'merge' })).status()).toBe(400);
  // A 65 KiB file and a body above the route limit (576 KiB).
  const huge = { 'locales/ct/board.json': JSON.stringify({ doctor: 'x'.repeat(66 * 1024) }) };
  expect((await post('preview', { files: huge, mode: 'merge' })).status()).toBeLessThan(500);
  const body = { files: { 'locales/ct/board.json': 'x'.repeat(700 * 1024) }, mode: 'merge' };
  expect((await post('preview', body)).status()).toBe(413);
  // Raw JSON with an own `__proto__` key in the body: never a 500, never stored.
  const raw = await a.post('/api/languages/import/commit', {
    headers: { 'content-type': 'application/json' },
    data: '{"__proto__":{"x":1},"files":{"locales/ct/board.json":"{\\"doctor\\":\\"p\\"}"},"mode":"merge","name":"Ct"}',
  });
  expect(raw.status()).toBeLessThan(500);
  expect(({} as Record<string, unknown>).x).toBeUndefined();
  const list = await (await a.get('/api/languages')).json();
  expect(JSON.stringify(list)).not.toContain('"polluted"');
  await a.dispose();
});

test('Excel import after the zip guard move: hostile .xlsx files get a friendly answer, never a hang', async ({
  browser,
}) => {
  const ctx = await browser.newContext({ locale: 'uk-UA', storageState: states.admin! });
  const page = await ctx.newPage();
  await page.goto(cabinetUrl());
  await expect(page.getByRole('heading', { level: 1, name: 'Розклад' })).toBeVisible();
  const xlsx = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const wb = (name = 'xl/workbook.xml'): CraftEntry => ({ name, data: Buffer.from('<workbook/>') });
  const template = readFileSync(
    path.resolve(import.meta.dirname, '../reference/schedule-template.xlsx'),
  );
  const lyingPacked = zerosDeflate(300_000_000); // about 290 KB of deflate for 300 MB of zeros
  const cases: { title: string; buffer: Buffer; text: RegExp; within?: number }[] = [
    {
      title: 'bomb: one 20 MB sheet of zeros',
      buffer: craftZip([
        wb(),
        { name: 'xl/worksheets/sheet1.xml', data: Buffer.alloc(20_000_000) },
      ]),
      text: /надто складну будову/,
    },
    {
      title: 'bomb: 2.5 MB of zeros (ratio)',
      buffer: craftZip([wb(), { name: 'xl/worksheets/sheet1.xml', data: Buffer.alloc(2_500_000) }]),
      text: /надто складну будову/,
    },
    {
      title: 'duplicate entry names',
      buffer: craftZip([wb(), wb()]),
      text: /надто складну будову/,
    },
    {
      title: 'too many entries',
      buffer: craftZip([wb(), ...Array.from({ length: 250 }, (_, i) => wb(`xl/x${i}.xml`))]),
      text: /надто складну будову/,
    },
    {
      title: 'truncated real template',
      buffer: template.subarray(0, template.length - 10),
      text: /Це не схоже на файл Excel|Не вдалося|надто складну/,
    },
    {
      title: 'garbage',
      buffer: randomBytes(5000),
      text: /Це не схоже на файл Excel/,
    },
    {
      title: 'lying header: declared 280000, stream of 300 MB',
      buffer: craftZip([
        wb(),
        { name: 'xl/worksheets/sheet1.xml', packed: lyingPacked, declaredSize: 280_000 },
      ]),
      text: /надто складну будову|Це не схоже на файл Excel|Не вдалося|не вдалося|пошкоджен/,
      within: 8000,
    },
  ];
  for (const c of cases) {
    const t0 = Date.now();
    await page.locator('input[type="file"]').setInputFiles({
      name: 'x.xlsx',
      mimeType: xlsx,
      buffer: c.buffer,
    });
    const dialog = page.getByRole('dialog');
    await expect(dialog, c.title).toContainText(c.text, { timeout: c.within ?? 10_000 });
    if (c.within) expect(Date.now() - t0, c.title).toBeLessThan(c.within);
    console.log(`excel ${c.title}: ${Date.now() - t0} ms`);
    await expect(dialog.getByRole('button', { name: 'Імпортувати' }), c.title).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
  // The real template still imports (preview shows 13 doctors).
  await page.locator('input[type="file"]').setInputFiles({
    name: 'schedule-template.xlsx',
    mimeType: xlsx,
    buffer: template,
  });
  await expect(page.getByRole('dialog')).toContainText('додано 13, оновлено 0');
  await page.keyboard.press('Escape');
  await ctx.close();
});

test('rate limits: 30 previews and 10 commits a minute per user; 401 and 403 callers consume nothing', async () => {
  const rl = await api(states.rl);
  const viewer = await api(states.viewer);
  const anon = await api(undefined);
  const files = {
    'locales/rl/board.json': '{"doctor":"x"}',
    'locales/rl/language.json': '{"code":"rl","name":"Limit"}',
  };
  const payload = { data: { files, mode: 'merge' } };
  for (const route of ['preview', 'commit']) {
    // 12 > the commit limit of 10: if the limiter ran before the guard these would turn into 429.
    for (let i = 0; i < 12; i++) {
      expect((await anon.post(`/api/languages/import/${route}`, payload)).status()).toBe(401);
      expect((await viewer.post(`/api/languages/import/${route}`, payload)).status()).toBe(403);
    }
  }
  // Full budgets are still there for the admin: 30 previews pass, the 31st is refused.
  for (let i = 1; i <= 30; i++) {
    expect((await rl.post('/api/languages/import/preview', payload)).status(), `preview ${i}`).toBe(
      200,
    );
  }
  const refused = await rl.post('/api/languages/import/preview', payload);
  expect(refused.status()).toBe(429);
  expect(((await refused.json()) as { error: { code: string } }).error.code).toBe(
    'too_many_requests',
  );
  // Commits have their own counter: 10 pass (the first creates the language), the 11th is refused.
  for (let i = 1; i <= 10; i++) {
    expect((await rl.post('/api/languages/import/commit', payload)).status(), `commit ${i}`).toBe(
      200,
    );
  }
  expect((await rl.post('/api/languages/import/commit', payload)).status()).toBe(429);
  expect(await strings('rl')).toEqual({ doctor: 'x' });
  await rl.dispose();
  await viewer.dispose();
  await anon.dispose();
});

import { readFile } from 'node:fs/promises';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { createPrisma } from '../apps/server/src/db.js';
import { DEMO_ORG_ID } from '../apps/server/src/seed.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';
import { loginGate } from './support/login-gate.js';

// Task 4.3c: export and import of a language folder (zip built and read in the browser).
test.use({ trace: 'off' }); // manual contexts + retained trace raced on the artifacts folder

const cabinetUrl = () => process.env.E2E_CABINET_URL!;
const playerUrl = () => process.env.E2E_PLAYER_URL!;
const SHOTS = 'docs/screenshots/i18n';
const db = () => createPrisma(process.env.E2E_DATABASE_URL!);

const DE_BOARD = {
  locale: 'de-DE',
  doctor: 'Fachrichtung',
  name: 'Name der Ärztin / des Arztes',
  cab: 'Zimmer',
  floorCol: 'Etage',
  floorTitle: '{n}. Etage',
  allFloors: 'Alle Etagen',
  day1: 'Mo',
  day2: 'Di',
  day3: 'Mi',
  day4: 'Do',
  day5: 'Fr',
  none: 'Keine Sprechstunde',
  noHours: 'keine Sprechstunde',
  page: 'Seite {p} von {n}',
  empty: 'Noch kein Sprechstundenplan',
  logoAlt: 'Logo des Krankenhauses',
};
const zip = (files: Record<string, string>) =>
  Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]))));
const deZip = () =>
  zip({
    'locales/de/board.json': JSON.stringify(DE_BOARD, null, 2),
    'locales/de/system.json': JSON.stringify({ loading: 'Laden…' }),
    'locales/de/language.json': JSON.stringify({ code: 'de', name: 'Deutsch' }),
  });
const upload = (name: string, buffer: Buffer) => ({ name, mimeType: 'application/zip', buffer });

async function clean() {
  const d = db();
  try {
    await d.doctor.deleteMany({ where: { organizationId: DEMO_ORG_ID } });
    await d.language.deleteMany({ where: { organizationId: DEMO_ORG_ID, code: 'de' } });
    await d.settings.updateMany({
      where: { organizationId: DEMO_ORG_ID },
      data: { langRotation: { langs: ['uk'], seconds: 15 } },
    });
  } finally {
    await d.$disconnect();
  }
}

test.beforeAll(async () => {
  await clean();
  const d = db();
  try {
    const floor = await d.floor.findFirstOrThrow({
      where: { organizationId: DEMO_ORG_ID, number: 1 },
    });
    await d.doctor.createMany({
      data: [
        ['Терапевт', 'Іваненко Марія Петрівна', '101'],
        ['Хірург', 'Згурський Юрій Андрійович', '103'],
      ].map(([spec, name, cabinet], i) => ({
        organizationId: DEMO_ORG_ID,
        floorId: floor.id,
        spec: spec!,
        name: name!,
        cabinet: cabinet!,
        hours: ['08:00–14:00', '09:00–15:00', '', '10:00–16:00', '08:00–12:00'],
        sortOrder: i,
      })),
    });
  } finally {
    await d.$disconnect();
  }
});
test.afterAll(clean);

async function login(page: Page) {
  await page.goto(cabinetUrl());
  await page.getByLabel('Логін').fill(ADMIN_LOGIN);
  await page.getByLabel('Пароль').fill(ADMIN_PASSWORD);
  await loginGate();
  await page.getByRole('button', { name: 'Увійти' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Розклад' })).toBeVisible();
}

async function pair(admin: Page, code: string) {
  await admin.getByRole('link', { name: 'Екрани' }).click();
  await admin.getByRole('button', { name: 'Підключити екран' }).click();
  const dialog = admin.getByRole('dialog', { name: 'Підключення екрана' });
  await dialog.getByLabel('Код з екрана').fill(code);
  await dialog.getByRole('button', { name: 'Далі' }).click();
  await dialog.getByLabel('Назва екрана').fill('Імпорт e2e');
  const select = dialog.getByLabel('Поверх');
  const value = await select.locator('option', { hasText: /^Поверх 1\b/ }).getAttribute('value');
  await select.selectOption(value!);
  await dialog.getByRole('button', { name: 'Підключити', exact: true }).click();
  await expect(dialog).toBeHidden();
}

const axe = (page: Page, include: string) =>
  new AxeBuilder({ page })
    .include(include)
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();

test('task 4.3c: import a German folder, export it, import it back; bad archives get friendly errors; the board shows the imported strings', async ({
  page: admin,
  browser,
}) => {
  await login(admin);
  await admin.getByRole('link', { name: 'Мови' }).click();
  await expect(admin.getByRole('heading', { level: 1, name: 'Мови' })).toBeVisible();
  await admin.getByRole('button', { name: 'Імпорт з архіву' }).click();
  const dialog = admin.getByRole('dialog', { name: 'Імпорт мови з архіву' });
  const file = dialog.locator('input[type="file"]');
  await expect(file).toBeFocused();

  // 1. Hostile and broken archives: a friendly error, nothing is created.
  await file.setInputFiles(
    upload('bomb.zip', Buffer.from(zipSync({ 'de/board.json': new Uint8Array(60_000) }))),
  );
  await expect(dialog.getByRole('alert')).toContainText('підозріло сильно стиснутий');
  await file.setInputFiles(
    upload('not.zip', Buffer.from('this is not a zip archive at all, sorry')),
  );
  await expect(dialog.getByRole('alert')).toContainText('не схожий на zip');
  await file.setInputFiles(upload('evil.zip', zip({ '../de/board.json': '{"doctor":"x"}' })));
  await expect(dialog.getByRole('table', { name: /Помилки: 1/ })).toContainText('Небезпечний шлях');
  await admin.screenshot({ path: `${SHOTS}/import-dialog-error.png` });
  await file.setInputFiles(
    upload(
      'bad.zip',
      zip({ 'locales/de/board.json': JSON.stringify({ page: 'Seite {x}', doctor: 'a‮b' }) }),
    ),
  );
  const errors = dialog.getByRole('table', { name: /Помилки: 2/ });
  await expect(errors).toBeVisible();
  await expect(errors).toContainText('Не збігаються позначки');
  await expect(dialog.getByRole('button', { name: 'Імпортувати' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  expect((await axe(admin, '[role="dialog"]')).violations.map((v) => v.id)).toEqual([]);

  // 2. A good folder: preview, then commit.
  await file.setInputFiles(upload('de.zip', deZip()));
  await expect(dialog.getByText('Нова мова: de')).toBeVisible();
  await expect(dialog.getByText(/Додається: 18/)).toBeVisible();
  await admin.screenshot({ path: `${SHOTS}/import-dialog-preview.png` });
  expect((await axe(admin, '[role="dialog"]')).violations.map((v) => v.id)).toEqual([]);
  await dialog.getByRole('button', { name: 'Імпортувати' }).click();
  await expect(dialog).toBeHidden();
  await expect(admin.getByText(/Мову «Deutsch» створено з архіву/).first()).toBeVisible();
  await expect(admin.getByRole('button', { name: 'Імпорт з архіву' })).toBeFocused();
  const row = admin.locator('li[data-code="de"]');
  await expect(row).toContainText('Deutsch');
  await expect(row).toContainText(/18 з \d+/);
  await admin.screenshot({ path: `${SHOTS}/languages-list-export.png` });

  // 3. Export it and import the downloaded file back: nothing changes.
  const [download] = await Promise.all([
    admin.waitForEvent('download'),
    row.getByRole('button', { name: /Експорт: мова «Deutsch»/ }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('de.zip');
  const path = await download.path();
  const entries = unzipSync(new Uint8Array(await readFile(path)));
  expect(Object.keys(entries).sort()).toEqual([
    'locales/de/alert.json',
    'locales/de/board.json',
    'locales/de/language.json',
    'locales/de/system.json',
  ]);
  const board = JSON.parse(new TextDecoder().decode(entries['locales/de/board.json'])) as Record<
    string,
    string
  >;
  expect(board.floorCol).toBe('Etage');
  await admin.getByRole('button', { name: 'Імпорт з архіву' }).click();
  await file.setInputFiles(upload('de-export.zip', Buffer.from(await readFile(path))));
  await expect(dialog.getByText('Змінюється: 0')).toBeVisible();
  await expect(dialog.getByText('Додається: 0')).toBeVisible();
  await expect(dialog.getByText(/Нічого не зміниться/)).toBeVisible();
  // Replace needs no confirmation when it clears nothing: the round trip is exact.
  await dialog.getByRole('radio', { name: /Замінити/ }).check();
  await expect(dialog.getByText('Очищується: 0')).toBeVisible();
  await dialog.getByRole('button', { name: 'Скасувати' }).click();
  await expect(dialog).toBeHidden();

  // 4. The board shows the imported German with the fake-clock rotation.
  const ctx = await browser.newContext({
    locale: 'uk-UA',
    viewport: { width: 1920, height: 1080 },
    reducedMotion: 'reduce',
  });
  const player = await ctx.newPage();
  await player.clock.install({ time: new Date('2026-01-07T10:00:00Z') });
  try {
    await player.goto(playerUrl());
    const label = await player.locator('.pair-code').getAttribute('aria-label');
    const code = (label ?? '').replace(/\s/g, '');
    expect(code).toMatch(/^\d{6}$/);
    await pair(admin, code);
    await admin.getByRole('link', { name: 'Мови' }).click();
    const list = admin.getByRole('group', { name: 'Які мови показувати' });
    await list.getByRole('checkbox', { name: /Deutsch/ }).check();
    await admin.getByLabel('Змінювати мову кожні (секунд)').fill('10');
    await admin.getByRole('button', { name: 'Зберегти мови' }).click();
    await expect(admin.getByText(/Збережено\. Табло оновиться/).first()).toBeVisible();
    await player.reload();
    await expect(player.getByText('Іваненко Марія Петрівна')).toBeVisible();
    await player.clock.runFor(10_000);
    await expect.poll(() => player.evaluate(() => document.documentElement.lang)).toBe('de');
    await expect(player.getByRole('columnheader', { name: 'Fachrichtung' })).toBeVisible();
    await player.screenshot({ path: `${SHOTS}/board-imported-de.png` });
  } finally {
    await ctx.close();
  }
});

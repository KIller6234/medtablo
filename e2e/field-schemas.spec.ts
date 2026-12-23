// СФ-1, СА-9 (ADR 0049): the owner creates a schema in the superadmin, adds fields from the keyboard,
// sees the preview of the record form, saves a version with a reason and downloads the Excel template.
//
// Run: LD_LIBRARY_PATH=$HOME/pwlibs/root/usr/lib/x86_64-linux-gnu npx playwright test --project=chromium e2e/field-schemas.spec.ts
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { createStaff, signInToClients } from './support/platform-session.js';

const shots = path.resolve(import.meta.dirname, '..', 'docs', 'screenshots');
const RUN = Date.now().toString(36);
const OWNER = `schemas-owner-${RUN}@platform.example`;
const CODE = `e2e-${RUN}`;

const withDb = async <T>(work: (db: ReturnType<typeof createPrisma>) => Promise<T>): Promise<T> => {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    return await work(db);
  } finally {
    await db.$disconnect();
  }
};
const serious = async (page: Page) => {
  const axe = await new AxeBuilder({ page }).analyze();
  return axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
};

test.afterAll(async () => {
  await withDb((db) => db.fieldSchema.deleteMany({ where: { code: CODE } }));
});

test('the owner creates a schema, edits it by keyboard, previews the form and downloads the template', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const secret = createStaff(OWNER, 'owner');
  const context = await browser.newContext({ locale: 'uk-UA', acceptDownloads: true });
  const page = await context.newPage();
  await page.setViewportSize({ width: 1440, height: 1400 });
  await signInToClients(page, OWNER, secret);
  await page.getByRole('navigation').getByRole('link', { name: 'Схеми й шаблони' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Схеми й шаблони' })).toBeFocused();

  // Create.
  await page.getByRole('button', { name: 'Нова схема' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Продукт').selectOption({ label: 'Освіта' });
  await dialog.getByLabel('Код схеми').fill(CODE);
  await dialog.getByLabel('Назва').fill('Розклад занять');
  await dialog.getByLabel('Причина').fill('Нова схема для освіти');
  await dialog.getByRole('button', { name: 'Створити' }).click();
  await expect(page.getByRole('button', { name: 'До списку схем' })).toBeVisible();

  // Add two fields with the keyboard only.
  const add = page.getByRole('button', { name: 'Додати поле' });
  await add.focus();
  await page.keyboard.press('Enter');
  const first = page.getByRole('group', { name: /Поле 1/ });
  await expect(first.getByLabel('Ключ')).toBeFocused();
  await first.getByLabel('Ключ').fill('title');
  await first.getByLabel('Назва (uk)').fill('Предмет');
  await first.getByLabel('Назва (en)').fill('Subject');
  await first.getByLabel("Обов'язкове").check();
  await add.focus();
  await page.keyboard.press('Enter');
  const second = page.getByRole('group', { name: /Поле 2/ });
  await second.getByLabel('Ключ').fill('kind');
  await second.getByLabel('Тип').selectOption('select');
  await second.getByLabel('Назва (uk)').fill('Вид');
  await second.getByLabel('Назва (en)').fill('Kind');
  await second.getByLabel('Варіанти').fill('lecture | Лекція | Lecture\nlab | Лабораторна | Lab');

  // A mistake is named at the field and nothing is sent.
  await second.getByLabel('Ключ').fill('Bad Key');
  await page.getByRole('button', { name: 'Зберегти нову версію' }).click();
  await expect(second.getByLabel('Ключ')).toHaveAttribute('aria-invalid', 'true');
  await expect(second.getByLabel('Ключ')).toBeFocused();
  await second.getByLabel('Ключ').fill('kind');

  // Reorder by keyboard.
  const down = page.getByRole('button', { name: 'Вниз: title' });
  await down.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('group').first()).toContainText('kind');
  await expect(down).toBeFocused();

  // The preview of the form.
  const preview = page.getByRole('region', { name: 'Перегляд форми запису' });
  await expect(preview.getByLabel('Вид')).toBeVisible();
  await preview.getByRole('button', { name: 'Перевірити запис' }).click();
  await expect(preview.getByText("Обов'язкове поле")).toBeVisible();
  await preview.getByLabel(/Предмет/).fill('Алгебра');
  await preview.getByRole('button', { name: 'Перевірити запис' }).click();
  await expect(preview.getByRole('status')).toHaveText('Запис коректний');

  // Save a version with a reason.
  await page.getByRole('button', { name: 'Зберегти нову версію' }).click();
  const save = page.getByRole('dialog');
  await save.getByLabel('Причина').fill('Перші два поля');
  await save.getByRole('button', { name: 'Зберегти' }).click();
  await expect(page.getByText('Збережено. Поточна версія 2')).toBeVisible();
  await expect(page.getByRole('row', { name: /Перші два поля/ })).toBeVisible();
  await page.screenshot({ path: path.join(shots, 'field-schemas-editor.png'), fullPage: true });
  expect(await serious(page)).toEqual([]);

  // Narrow windows: the actions of the history stay visible and nothing scrolls sideways.
  for (const width of [900, 360]) {
    await page.setViewportSize({ width, height: 1200 });
    const view = page.getByRole('button', { name: 'Переглянути 1' });
    await view.scrollIntoViewIfNeeded();
    await expect(view).toBeVisible();
    const box = await view.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page.screenshot({
      path: path.join(shots, `field-schemas-editor-${width}.png`),
      fullPage: true,
    });
    expect(await serious(page)).toEqual([]);
  }
  await page.setViewportSize({ width: 1440, height: 1400 });

  // The Excel template.
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Завантажити шаблон (uk)' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe(`education-${CODE}-uk.xlsx`);
  const saved = await file.path();
  expect(saved).toBeTruthy();
  await expect(page.getByText('Шаблон завантажено')).toBeVisible();

  // The list.
  await page.getByRole('button', { name: 'До списку схем' }).click();
  const row = page.getByRole('row', { name: new RegExp(CODE) });
  await expect(row).toContainText('Освіта');
  await expect(row).toContainText('2');
  await page.screenshot({ path: path.join(shots, 'field-schemas-list.png') });
  expect(await serious(page)).toEqual([]);
  await context.close();
});

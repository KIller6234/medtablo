import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';
import { loginGate } from './support/login-gate.js';

const cabinetUrl = () => process.env.E2E_CABINET_URL!;
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const TEMPLATE = path.resolve(import.meta.dirname, '../reference/schedule-template.xlsx');

async function login(page: Page) {
  await page.goto(cabinetUrl());
  await page.getByLabel('Логін').fill(ADMIN_LOGIN);
  await page.getByLabel('Пароль').fill(ADMIN_PASSWORD);
  await loginGate();
  await page.getByRole('button', { name: 'Увійти' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Розклад' })).toBeVisible();
}

test.describe('Excel import through the real admin UI', () => {
  test('broken files give a clear error and nothing is imported', async ({ page }) => {
    await login(page);
    const cases = [
      { name: 'empty.xlsx', buffer: Buffer.alloc(0), message: 'Файл порожній' },
      {
        name: 'garbage.xlsx',
        buffer: Buffer.from('this is not a spreadsheet at all'),
        message: 'Це не схоже на файл Excel',
      },
      {
        name: 'truncated.xlsx',
        buffer: readFileSync(TEMPLATE).subarray(0, 700),
        message: 'Це не схоже на файл Excel',
      },
      { name: 'notes.txt', buffer: Buffer.from('x'), message: 'Підтримується лише файл .xlsx' },
    ];
    for (const c of cases) {
      await page.locator('input[type="file"]').setInputFiles({ ...c, mimeType: XLSX });
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByRole('alert').first()).toBeVisible();
      await expect(dialog).toContainText(c.message);
      await expect(dialog.getByRole('button', { name: 'Імпортувати' })).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    }
    await expect(page.getByText('Калиничев')).toHaveCount(0);
  });

  test('the real reference/schedule-template.xlsx imports without manual fixes', async ({
    page,
  }) => {
    await login(page);
    await page.locator('input[type="file"]').setInputFiles({
      name: 'schedule-template.xlsx',
      mimeType: XLSX,
      buffer: readFileSync(TEMPLATE),
    });
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('button', { name: 'Імпортувати' })).toBeVisible();
    await expect(dialog).toContainText('додано 13, оновлено 0');
    await expect(dialog).toContainText('помилок 0');
    await dialog.getByRole('button', { name: 'Імпортувати' }).click();
    await expect(dialog).toBeHidden();
    for (const surname of ['Уварова', 'Калиничев', 'Власенко', 'Романова']) {
      await expect(page.getByText(surname).first()).toBeVisible();
    }
  });
});

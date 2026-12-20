// Task P2.13 (ADR 0044): the administrator edits the text of a mail, sees the preview with example
// data, saves it and resets it to the built-in text.
//
// Run: LD_LIBRARY_PATH=$HOME/pwlibs/root/usr/lib/x86_64-linux-gnu npx playwright test --project=chromium e2e/mail-templates.spec.ts
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { loginGate } from './support/login-gate.js';
import {
  createSecondOrg,
  ORG2_LOGIN,
  ORG2_PASSWORD,
  type SecondOrg,
} from './support/second-org.js';

const shots = path.resolve(import.meta.dirname, '..', 'docs', 'screenshots');
const SUFFIX = '_mailtpl';
let org: SecondOrg;

test.beforeAll(async () => {
  org = await createSecondOrg(3, SUFFIX);
});
test.afterAll(async () => {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    await db.mailTemplate.deleteMany({ where: { organizationId: org.id } });
  } finally {
    await db.$disconnect();
  }
  await org.remove();
});

test('edit, preview, save, reset', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await loginGate();
  await page.goto(process.env.E2E_CABINET_URL!);
  await page.getByLabel('Логін').fill(`${ORG2_LOGIN}${SUFFIX}`);
  await page.getByLabel('Пароль').fill(ORG2_PASSWORD);
  await page.getByRole('button', { name: 'Увійти' }).click();
  await page.getByRole('link', { name: 'Листи' }).click();
  await expect(page.getByText('Зараз надсилається типовий текст.')).toBeVisible();

  await page.getByLabel('Лист', { exact: true }).selectOption('password_reset');
  const body = page.getByLabel('Текст листа');
  await body.fill('Вітаємо у «{{orgName}}». Новий пароль: {{link}} (діє {{expiresIn}}).');
  await page.getByLabel('Тема листа').fill('Пароль для {{userName}}');

  await page.getByRole('button', { name: 'Попередній перегляд' }).click();
  await expect(page.getByText(/Вітаємо у «Міська лікарня №1»/)).toBeVisible();
  await page.screenshot({ path: path.join(shots, 'mail-templates-cabinet.png'), fullPage: true });
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual(
    [],
  );

  // A text without the link is refused, with the reason.
  await body.fill('Без посилання');
  await page.getByRole('button', { name: 'Зберегти' }).click();
  await expect(page.getByRole('alert')).toContainText('{{link}}');

  await body.fill('Вітаємо у «{{orgName}}». Новий пароль: {{link}} (діє {{expiresIn}}).');
  await page.getByRole('button', { name: 'Зберегти' }).click();
  await expect(page.getByText('Збережено. Наступні листи підуть із цим текстом.')).toBeVisible();
  await page.reload();
  await page.getByLabel('Лист', { exact: true }).selectOption('password_reset');
  await expect(page.getByText('Зараз надсилається ваш текст.')).toBeVisible();
  await expect(page.getByLabel('Тема листа')).toHaveValue('Пароль для {{userName}}');

  await page.getByRole('button', { name: 'Скинути до типового' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Скинути до типового' }).click();
  await expect(page.getByText('Зараз надсилається типовий текст.')).toBeVisible();
});

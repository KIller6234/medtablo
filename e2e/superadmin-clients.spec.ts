// СА-2, ДП-2, СА-16: the operator creates a client, adds a branch, grants МедТабло and extends it.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { base32Decode, totpCode, totpStep } from '../apps/server/src/platform/totp.js';
import { PLATFORM_KEY_SECRET } from './support/stack.js';
import { loginGate } from './support/login-gate.js';

const root = path.resolve(import.meta.dirname, '..');
const EMAIL = 'clients-owner@platform.example';
const PASSWORD = 'e2e-platform-password';
const NAME =
  'Комунальне некомерційне підприємство «Центр первинної медико-санітарної допомоги № 3»';

function createOwner(): string {
  const out = execFileSync(
    process.execPath,
    ['--import', 'tsx', 'apps/server/src/platform-user-cli.ts', EMAIL, 'Власник', 'owner'],
    {
      cwd: root,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        DATABASE_URL: process.env.E2E_DATABASE_URL,
        PLATFORM_KEY_SECRET,
        PLATFORM_USER_PASSWORD: PASSWORD,
      },
    },
  );
  const secret = /Secret: ([A-Z2-7]+)/.exec(out)?.[1];
  if (!secret) throw new Error('the command printed no secret');
  return secret;
}

const check = async (page: Page, shot: string) => {
  expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);
  // The page itself never scrolls sideways: wide tables scroll inside their own box.
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
  await page.screenshot({
    path: path.join(root, `docs/screenshots/superadmin-${shot}.png`),
    fullPage: true,
  });
};

test('create a client, grant the access, extend it', async ({ page, context }) => {
  const secret = createOwner();
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(process.env.E2E_PLATFORM_URL!);
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Пароль').fill(PASSWORD);
  await page
    .getByLabel('Код із застосунку')
    .fill(totpCode(base32Decode(secret), totpStep(Date.now())));
  await loginGate();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Огляд' })).toBeFocused();
  await page.getByRole('navigation').getByRole('link', { name: 'Клієнти' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Клієнти' })).toBeFocused();

  // New client, by keyboard.
  await page.getByRole('link', { name: 'Новий клієнт' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 2, name: 'Новий клієнт' })).toBeFocused();
  await expect(page).toHaveTitle('Новий клієнт — МедТабло суперадмінка');
  await page.getByLabel('Назва').fill(NAME);
  await page.getByLabel('ЄДРПОУ').fill('40123456');
  await page.getByLabel('Область').selectOption({ label: 'Київська' });
  await page.getByLabel('Контактна особа').fill('Олена Коваль');
  await page.getByLabel('Причина').fill('Договір № 7 від 08.12.2026');
  await check(page, 'client-new');
  await page.getByRole('button', { name: 'Створити клієнта' }).press('Enter');

  await expect(page.getByRole('heading', { level: 2, name: NAME })).toBeFocused();
  await expect(page).toHaveTitle(`${NAME} — МедТабло суперадмінка`);
  const address = await page.locator('code').first().innerText();
  expect(address).toMatch(/\/organization\/[0-9a-f-]{36}$/);
  await page.getByRole('button', { name: 'Копіювати: Постійна адреса' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(address);

  // A branch; Esc closes the dialog and the focus returns to its button.
  const addBranch = page.getByRole('button', { name: 'Додати філію' });
  await addBranch.press('Enter');
  await expect(page.getByLabel('Назва філії')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(addBranch).toBeFocused();
  await addBranch.press('Enter');
  await page.getByLabel('Назва філії').fill('Амбулаторія с. Гора');
  await page.getByLabel('Причина').fill('Друга будівля');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('rowheader', { name: 'Амбулаторія с. Гора' })).toBeVisible();

  // Grant.
  await page.getByRole('link', { name: 'Видати доступ' }).click();
  await page.getByLabel('Продукт').selectOption('medical');
  await page.getByLabel('Кінець (включно)').fill('2099-01-31');
  const limits = page.getByRole('group', { name: 'Ліміти доступу' });
  await limits.getByLabel('Екрани').fill('3');
  await limits.getByLabel('Філії').fill('2');
  await limits.getByLabel('Користувачі').fill('5');
  await page.getByLabel('Черга').check();
  await page.getByLabel('Вибрані філії').check();
  await page.getByLabel('Амбулаторія с. Гора').check();
  await page.getByLabel('Ціна, грн').fill('1250,50');
  await page.getByLabel('Примітка (договір, закупівля)').fill('Договір № 7');
  await page.getByLabel('Причина').fill('Оплачено перший період');
  await check(page, 'grant');
  await page.getByRole('button', { name: 'Видати доступ' }).click();

  const access = page.getByRole('region', { name: 'Доступи' }).getByRole('row').nth(1);
  await expect(access).toContainText('31.01.2099');
  await expect(access).toContainText('Амбулаторія с. Гора');

  // Extend by three months: the month end is kept inside the month.
  await access.getByRole('button', { name: 'Продовжити' }).press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Продовжити доступ' });
  await dialog.getByLabel('3 місяці').check();
  await dialog.getByLabel('Коментар').fill('Рахунок № 12');
  await page.screenshot({ path: path.join(root, 'docs/screenshots/superadmin-extend.png') });
  expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);
  await dialog.getByRole('button', { name: 'Продовжити' }).click();
  await expect(page.getByText('Доступ продовжено до 30.04.2099')).toBeVisible();
  await expect(access).toContainText('30.04.2099');
  const history = page.getByRole('region', { name: 'Історія змін' });
  await expect(history).toContainText('Рахунок № 12');
  await expect(history).toContainText('Кінець: 31.01.2099');
  await check(page, 'client-card');

  // The list finds the client by its EDRPOU.
  await page.getByRole('link', { name: '← До списку клієнтів' }).click();
  await page.getByLabel('Пошук: назва або ЄДРПОУ').fill('40123456');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Знайдено: 1')).toBeVisible();
  await expect(page.getByRole('link', { name: NAME })).toBeVisible();
  await expect(page).toHaveTitle('Клієнти — МедТабло суперадмінка');
  await check(page, 'clients-list');
});

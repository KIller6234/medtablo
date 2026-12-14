// ДП-1, СА-5, СА-13: the owner edits a product, looks through the screens of every client and finds
// the change in the journal; the manager can do neither the edit nor the journal.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { base32Decode, totpCode, totpStep } from '../apps/server/src/platform/totp.js';
import { PLATFORM_KEY_SECRET } from './support/stack.js';
import { loginGate } from './support/login-gate.js';

const root = path.resolve(import.meta.dirname, '..');
const PASSWORD = 'e2e-platform-password';
const ORG = 'org_e2e_catalogue';
const CLIENT = 'Комунальне некомерційне підприємство «Міська клінічна лікарня швидкої допомоги»';
const REASON = 'Оновили опис перед стартом продажів';

function createUser(email: string, role: 'owner' | 'manager'): string {
  const out = execFileSync(
    process.execPath,
    ['--import', 'tsx', 'apps/server/src/platform-user-cli.ts', email, 'Оператор', role],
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

/** One client with an online and a never connected screen. Left behind: the stack is temporary. */
async function seedScreens(): Promise<void> {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    await db.organization.create({ data: { id: ORG, name: CLIENT, region: 10 } });
    const branch = await db.branch.create({
      data: { organizationId: ORG, name: 'Корпус на вулиці Центральній' },
    });
    const floor = await db.floor.create({
      data: { organizationId: ORG, number: 2, name: 'Педіатричне відділення' },
    });
    await db.screen.create({
      data: {
        organizationId: ORG,
        name: 'Хол біля реєстратури',
        branchId: branch.id,
        floorId: floor.id,
        // A paired screen (it has a token) that was seen just now: the "online" filter needs both.
        tokenHash: 'e2e-catalogue-paired-screen',
        lastSeenAt: new Date(),
      },
    });
    // Paired but never connected: "Не підключався" (without a token the screen is "Відв’язаний").
    await db.screen.create({
      data: { organizationId: ORG, name: 'Запасний телевізор', tokenHash: 'e2e-catalogue-spare' },
    });
  } finally {
    await db.$disconnect();
  }
}

async function signIn(page: Page, email: string, secret: string): Promise<void> {
  await page.goto(process.env.E2E_PLATFORM_URL!);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Пароль').fill(PASSWORD);
  await page
    .getByLabel('Код із застосунку')
    .fill(totpCode(base32Decode(secret), totpStep(Date.now())));
  await loginGate();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Огляд' })).toBeFocused();
  await page.getByRole('navigation').getByRole('link', { name: 'Клієнти' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Клієнти' })).toBeFocused();
}

const open = async (page: Page, name: string) => {
  await page.getByRole('navigation').getByRole('link', { name }).press('Enter');
  await expect(page.getByRole('heading', { level: 1, name })).toBeFocused();
  await expect(page).toHaveTitle(`${name} — МедТабло суперадмінка`);
};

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

test('catalogue, screens of all clients and the journal', async ({ page, browser }) => {
  const owner = createUser('catalogue-owner@platform.example', 'owner');
  const manager = createUser('catalogue-manager@platform.example', 'manager');
  await seedScreens();
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, 'catalogue-owner@platform.example', owner);

  // The catalogue, by keyboard.
  await open(page, 'Продукти');
  const edit = page.getByRole('button', { name: /^Редагувати: Спорт/ });
  await edit.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Назва')).toBeFocused();
  await dialog.getByLabel('Опис').fill('Розклад секцій і тренувань');
  await dialog.getByLabel('Причина').fill(REASON);
  await page.screenshot({ path: path.join(root, 'docs/screenshots/superadmin-product-edit.png') });
  await dialog.getByRole('button', { name: 'Зберегти' }).press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(edit).toBeFocused();
  await expect(page.getByRole('cell', { name: 'Розклад секцій і тренувань' })).toBeVisible();
  await check(page, 'products');

  // Screens: filter by client and connection.
  await open(page, 'Екрани');
  await page.getByRole('combobox', { name: 'Клієнт' }).selectOption({ label: CLIENT });
  await page.getByLabel('Зв’язок').selectOption('online');
  await page.getByRole('button', { name: 'Знайти' }).press('Enter');
  await expect(page.getByText('Знайдено: 1')).toBeVisible();
  await expect(page.getByRole('rowheader', { name: 'Хол біля реєстратури' })).toBeVisible();
  await page.getByRole('link', { name: 'Скинути' }).click();
  await page.getByLabel(/^Пошук/).fill('Запасний');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('cell', { name: 'Не підключався' })).toBeVisible();
  await page.getByRole('link', { name: 'Скинути' }).click();
  await expect(page.getByRole('rowheader', { name: 'Хол біля реєстратури' })).toBeVisible();
  await check(page, 'screens');

  // The journal has the edit with before, after and the reason.
  await open(page, 'Журнал');
  await page.getByRole('combobox', { name: 'Дія' }).selectOption('product.update');
  await page.getByLabel('Хто (email або логін)').fill('catalogue-owner');
  await page.keyboard.press('Enter');
  const row = page.getByRole('row').filter({ hasText: REASON });
  await expect(row).toContainText('Змінено продукт');
  await row.locator('summary').press('Enter');
  await expect(row).toContainText('Опис: Розклад секцій і тренувань');
  await check(page, 'journal');

  // The manager reads the catalogue and has no journal.
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const other = await context.newPage();
  await signIn(other, 'catalogue-manager@platform.example', manager);
  await expect(other.getByRole('navigation').getByRole('link', { name: 'Журнал' })).toHaveCount(0);
  await open(other, 'Продукти');
  await expect(other.getByRole('rowheader', { name: 'МедТабло' })).toBeVisible();
  await expect(other.getByRole('button', { name: /Редагувати/ })).toHaveCount(0);
  await context.close();
});

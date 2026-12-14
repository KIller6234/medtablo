// ДП-5, ДП-6: the operator grants a clinic a 3-screen access; the clinic's cabinet refuses the 4th
// screen with the plan message; the access is suspended and the alert already on the boards stays (ДП-5).
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { base32Decode, totpCode, totpStep } from '../apps/server/src/platform/totp.js';
import { pairingCode } from './support/admin-api.js';
import { loginGate } from './support/login-gate.js';
import { createSecondOrg, ORG2_LOGIN, ORG2_PASSWORD } from './support/second-org.js';
import { PLATFORM_KEY_SECRET } from './support/stack.js';

const root = path.resolve(import.meta.dirname, '..');
const EMAIL = 'limit-owner@platform.example';
const PASSWORD = 'e2e-platform-password';
const CLINIC = 'Другий заклад (e2e)-limit';
const REFUSAL = 'Ваш тариф дозволяє 3 екрани, зверніться до адміністратора платформи';

const SUFFIX = '-limit';
const contexts: BrowserContext[] = [];

// The clinic stays in the temporary database: its platform journal rows are immutable.
test.beforeAll(async () => {
  await createSecondOrg(5, SUFFIX);
});

test.afterAll(async () => {
  for (const c of contexts.splice(0)) await c.close().catch(() => {});
});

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

test('3-screen access: 4th screen refused; a suspended clinic keeps the alert on its boards', async ({
  page: platform,
  browser,
}) => {
  test.setTimeout(180_000);
  const newPage = async () => {
    const context = await browser.newContext({ locale: 'uk-UA' });
    contexts.push(context);
    return context.newPage();
  };

  // 1. The operator grants the access.
  const secret = createOwner();
  await platform.setViewportSize({ width: 1440, height: 900 });
  await platform.goto(process.env.E2E_PLATFORM_URL!);
  await platform.getByLabel('Email').fill(EMAIL);
  await platform.getByLabel('Пароль').fill(PASSWORD);
  await platform
    .getByLabel('Код із застосунку')
    .fill(totpCode(base32Decode(secret), totpStep(Date.now())));
  await loginGate();
  await platform.keyboard.press('Enter');
  await platform.getByRole('navigation').getByRole('link', { name: 'Клієнти' }).click();
  await platform.getByRole('link', { name: CLINIC }).click();
  await platform.getByRole('link', { name: 'Видати доступ' }).click();
  await platform.getByLabel('Продукт').selectOption('medical');
  await platform.getByLabel('Кінець (включно)').fill('2099-01-31');
  const limits = platform.getByRole('group', { name: 'Ліміти доступу' });
  await limits.getByLabel('Екрани').fill('3');
  await limits.getByLabel('Філії').fill('1');
  await limits.getByLabel('Користувачі').fill('5');
  await platform.getByLabel('Причина').fill('Ліміт трьох екранів');
  await platform.getByRole('button', { name: 'Видати доступ' }).click();
  const access = platform.getByRole('region', { name: 'Доступи' }).getByRole('row').nth(1);
  await expect(access).toContainText('Екрани: 3');

  // 2. The cabinet connects three screens and is refused the fourth.
  const admin = await newPage();
  await admin.goto(process.env.E2E_CABINET_URL!);
  await admin.getByLabel('Логін').fill(`${ORG2_LOGIN}${SUFFIX}`);
  await admin.getByLabel('Пароль').fill(ORG2_PASSWORD);
  await loginGate();
  await admin.getByRole('button', { name: 'Увійти' }).click();
  await expect(admin.getByRole('heading', { level: 1, name: 'Розклад' })).toBeVisible();
  await admin.getByRole('link', { name: 'Екрани' }).click();

  const boards: Page[] = [];
  const dialog = admin.getByRole('dialog', { name: 'Підключення екрана' });
  const connect = async (n: number) => {
    const board = await newPage();
    boards.push(board);
    await board.goto(process.env.E2E_PLAYER_URL!);
    const code = await pairingCode(board);
    await admin.getByRole('button', { name: 'Підключити екран' }).click();
    await dialog.getByLabel('Код з екрана').fill(code);
    await dialog.getByRole('button', { name: 'Далі' }).click();
    await dialog.getByLabel('Назва екрана').fill(`Табло ${n}`);
    await dialog.getByRole('button', { name: 'Підключити', exact: true }).click();
  };
  for (const n of [1, 2, 3]) {
    await connect(n);
    await expect(dialog).toBeHidden();
  }
  await connect(4);
  await expect(dialog.getByText(REFUSAL)).toBeVisible();
  await admin.screenshot({
    path: path.join(root, 'docs/screenshots/superadmin-limit-refused.png'),
  });
  await expect(boards[3]!.locator('.pair-code')).toBeVisible();
  await admin.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(admin.getByText('Табло 4', { exact: true })).toHaveCount(0);

  // 3. The clinic starts a test alert while its access is still open.
  await admin.getByRole('link', { name: 'Тривоги' }).click();
  await admin.getByRole('button', { name: 'Тест червоний' }).click();
  await admin.getByRole('alertdialog').getByRole('button', { name: 'Запустити тест' }).click();
  const alertOf = (board: Page) => board.locator('.alert-screen:not(.alert-clear)');
  for (const board of boards.slice(0, 3))
    await expect(alertOf(board)).toBeVisible({ timeout: 5_000 });

  // 4. The operator suspends the access: the cabinet becomes view-only (ADR 0021) and the alert
  // that is on the boards stays (ДП-5: only a closed access turns the alerts off).
  await access.getByRole('button', { name: 'Змінити статус' }).click();
  const status = platform.getByRole('dialog', { name: 'Змінити статус' });
  await status.getByLabel('Новий статус').selectOption('suspended');
  await status.getByLabel('Причина').fill('Не оплачено');
  await status.getByRole('button', { name: 'Змінити статус' }).click();
  await expect(access).toContainText('Призупинений');
  for (const board of boards.slice(0, 3)) {
    const alert = alertOf(board);
    await expect(alert).toBeVisible({ timeout: 5_000 });
    await expect(alert).toHaveAttribute('data-alert', 'red');
    await expect(alert.locator('.alert-title')).toHaveText('УВАГА! ОГОЛОШЕНО ПОВІТРЯНУ ТРИВОГУ');
    await expect(alert.getByTestId('alert-test')).toHaveText('ТЕСТ');
  }
});

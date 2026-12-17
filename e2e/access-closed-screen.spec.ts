// ДП-4 / ДП-5 (ADR 0021): a closed client. The board shows "Доступ завершено" instead of the
// schedule (and never an "all clear" after the alert goes); the cabinet shows a large final notice,
// stays view-only, reading and export are open, sign-out works. The operator closes the access in
// the platform UI (that also bumps the state version of the clinic: no reload of the board needed).
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { base32Decode, totpCode, totpStep } from '../apps/server/src/platform/totp.js';
import { pairingCode } from './support/admin-api.js';
import { loginGate } from './support/login-gate.js';
import { createSecondOrg, ORG2_LOGIN, ORG2_PASSWORD } from './support/second-org.js';
import { PLATFORM_KEY_SECRET } from './support/stack.js';
import { nextCode, STEP_UP_TITLE } from './support/step-up.js';

const root = path.resolve(import.meta.dirname, '..');
const shots = path.join(root, 'docs', 'screenshots');
const RUN = Date.now().toString(36);
const EMAIL = `closed-screen-${RUN}@platform.example`;
const PASSWORD = 'e2e-platform-password';
const SUFFIX = `-clsd${RUN}`;
const NAME = `Другий заклад (e2e)${SUFFIX}`;
const DAY = 86_400_000;
const SIZES = [
  { width: 1920, height: 1080 },
  { width: 1024, height: 600 },
] as const;

test.beforeAll(async () => {
  const org = await createSecondOrg(6, SUFFIX);
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    // Lapsed (writes still work), so that the board can be paired before the operator closes it.
    await db.entitlement.create({
      data: {
        organizationId: org.id,
        productCode: 'medical',
        limits: { screens: 5, branches: 5, users: 5 },
        startsAt: new Date(Date.now() - 60 * DAY),
        endsAt: new Date(Date.now() - 2 * DAY),
        status: 'past_due',
        createdBy: 'system',
      },
    });
  } finally {
    await db.$disconnect();
  }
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

async function signIn(admin: Page) {
  await admin.goto(process.env.E2E_CABINET_URL!);
  await admin.getByLabel('Логін').fill(`${ORG2_LOGIN}${SUFFIX}`);
  await admin.getByLabel('Пароль').fill(ORG2_PASSWORD);
  await loginGate();
  await admin.getByLabel('Пароль').press('Enter');
  await expect(admin.getByRole('navigation', { name: 'Розділи' })).toBeVisible();
}

test('a closed client: board says "Доступ завершено", cabinet is a final view-only notice', async ({
  page: platform,
  browser,
}) => {
  test.setTimeout(240_000);
  const ctxAdmin = await browser.newContext({ locale: 'uk-UA' });
  const ctxBoard = await browser.newContext({ locale: 'uk-UA' });
  try {
    const admin = await ctxAdmin.newPage();
    const board = await ctxBoard.newPage();
    await signIn(admin);
    await admin.getByRole('link', { name: 'Екрани' }).click();
    await board.goto(process.env.E2E_PLAYER_URL!);
    const code = await pairingCode(board);
    await admin.getByRole('button', { name: 'Підключити екран' }).click();
    const dialog = admin.getByRole('dialog', { name: 'Підключення екрана' });
    await dialog.getByLabel('Код з екрана').fill(code);
    await dialog.getByRole('button', { name: 'Далі' }).click();
    await dialog.getByLabel('Назва екрана').fill('Табло закритого');
    await dialog.getByRole('button', { name: 'Підключити', exact: true }).click();
    await expect(dialog).toBeHidden();
    await admin.getByRole('link', { name: 'Тривоги' }).click();
    await admin.getByRole('button', { name: 'Тест червоний' }).click();
    await admin.getByRole('alertdialog').getByRole('button', { name: 'Запустити тест' }).click();
    await expect(board.locator('.alert-screen:not(.alert-clear)')).toBeVisible({ timeout: 5_000 });

    // The operator closes the access.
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
    await expect(platform.getByRole('heading', { name: 'Список клієнтів' })).toBeVisible();
    await platform.getByLabel('Пошук: назва або ЄДРПОУ').fill(NAME);
    await platform.getByRole('button', { name: 'Знайти' }).click();
    await platform.getByRole('link', { name: NAME }).click();
    await platform
      .getByRole('region', { name: 'Доступи' })
      .getByRole('row')
      .nth(1)
      .getByRole('button', { name: 'Змінити статус' })
      .click();
    const status = platform.getByRole('dialog', { name: 'Змінити статус' });
    await status.getByLabel('Новий статус').selectOption('closed');
    // Closing is guarded: the operator types the client's name exactly as on the card.
    await status.getByLabel('Щоб підтвердити, введіть назву клієнта').fill(NAME);
    await status.getByLabel('Причина').fill('Перевірка екрана «Доступ завершено»');
    await status.getByRole('button', { name: 'Змінити статус' }).click();
    // ADR 0038: closing needs a fresh code; the filled form stays as it is.
    const stepUp = platform.getByRole('dialog', { name: STEP_UP_TITLE });
    await stepUp.getByLabel('Код із застосунку').fill(nextCode(secret));
    await platform.keyboard.press('Enter');
    await expect(status).toBeHidden();

    // Board: the closed screen replaces the alert, and the all-clear never shows.
    const closed = board.getByRole('main');
    await expect(closed).toContainText('Доступ до сервісу завершено', { timeout: 8_000 });
    await expect(closed).toContainText('Access to the service has ended');
    // R1.2: the contact of the platform when it is configured, else its administrator.
    await expect(closed).toContainText(/адміністратора платформи|підтримки платформи/);
    await expect(board.locator('.alert-screen')).toHaveCount(0);
    await expect(board.getByText(/ВІДБІЙ/)).toHaveCount(0);
    await expect(board.locator('.sched')).toHaveCount(0);
    await expect(board.locator('html')).toHaveAttribute('lang', 'uk');
    for (const size of SIZES) {
      await board.setViewportSize(size);
      const fits = await closed.evaluate(
        (el) => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1,
      );
      expect(fits).toBe(true);
      await board.screenshot({
        path: path.join(shots, `access-closed-board-${size.width}x${size.height}.png`),
      });
    }
    const boardAxe = await new AxeBuilder({ page: board })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(boardAxe.violations).toEqual([]);

    // Cabinet: a final notice; view-only; reading and export open; password and sign-out work.
    await admin.reload();
    const notice = admin.getByRole('region', { name: 'Статус доступу' });
    await expect(notice).toContainText('Доступ до сервісу завершено');
    await expect(notice).toContainText('Строк доступу закінчився');
    await expect(notice).toContainText('експорт');
    await expect(notice).toContainText(/адміністратора платформи|Контакти підтримки платформи/);
    await admin.getByRole('link', { name: 'Розклад' }).click();
    await expect(admin.getByRole('button', { name: 'Експорт в Excel' })).toBeVisible();
    await admin.goto(`${process.env.E2E_CABINET_URL!}#/floors`);
    await expect(admin.getByRole('table', { name: 'Поверхи закладу' })).toBeVisible();
    for (const size of SIZES) {
      await admin.setViewportSize(size);
      await expect(notice).toBeVisible();
      const overflow = await admin.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(overflow).toBe(false);
      await admin.screenshot({
        path: path.join(shots, `access-closed-cabinet-${size.width}x${size.height}.png`),
      });
    }
    const axe = await new AxeBuilder({ page: admin })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(axe.violations).toEqual([]);
    await admin.getByRole('button', { name: 'Змінити пароль' }).click();
    await expect(admin.getByRole('dialog')).toBeVisible();
    await admin.keyboard.press('Escape');
    await admin.getByRole('button', { name: 'Вийти' }).click();
    await expect(admin.getByLabel('Логін')).toBeVisible();
  } finally {
    await ctxAdmin.close().catch(() => {});
    await ctxBoard.close().catch(() => {});
  }
});

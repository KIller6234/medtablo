// ДП-5 (ADR 0021): only a CLOSED access turns the alerts off. Two clinics watch the boards of a test
// alert; the operator suspends the first (the alert stays) and closes the second (the alert goes, the
// schedule stays). The status is changed in the platform UI, which also bumps the state version of the
// clinic: no reload of the board is needed.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { base32Decode, totpCode, totpStep } from '../apps/server/src/platform/totp.js';
import { pairingCode } from './support/admin-api.js';
import { loginGate } from './support/login-gate.js';
import { createSecondOrg, ORG2_LOGIN, ORG2_PASSWORD } from './support/second-org.js';
import { PLATFORM_KEY_SECRET } from './support/stack.js';
import { nextCode, STEP_UP_TITLE } from './support/step-up.js';

const root = path.resolve(import.meta.dirname, '..');
const RUN = Date.now().toString(36);
const EMAIL = `alerts-status-${RUN}@platform.example`;
const PASSWORD = 'e2e-platform-password';
const DAY = 86_400_000;

type Target = 'suspended' | 'closed';
const clinics: Record<Target, { suffix: string; name: string; oblast: number }> = {
  suspended: { suffix: `-alsus${RUN}`, name: `Другий заклад (e2e)-alsus${RUN}`, oblast: 3 },
  closed: { suffix: `-alclo${RUN}`, name: `Другий заклад (e2e)-alclo${RUN}`, oblast: 4 },
};
const contexts: BrowserContext[] = [];

test.beforeAll(async () => {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    for (const c of Object.values(clinics)) {
      const org = await createSecondOrg(c.oblast, c.suffix);
      await db.entitlement.create({
        data: {
          organizationId: org.id,
          productCode: 'medical',
          limits: { screens: 5, branches: 5, users: 5 },
          options: ['queue'],
          startsAt: new Date(Date.now() - 30 * DAY),
          endsAt: new Date(Date.now() + 300 * DAY),
          status: 'active',
          createdBy: 'system',
        },
      });
    }
  } finally {
    await db.$disconnect();
  }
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

test('suspended keeps the alert on its board, closed loses it', async ({
  page: platform,
  browser,
}) => {
  test.setTimeout(240_000);
  const newPage = async () => {
    const context = await browser.newContext({ locale: 'uk-UA' });
    contexts.push(context);
    return context.newPage();
  };

  // A board of each clinic, connected and showing an alert while the access is active.
  const boards = {} as Record<Target, Page>;
  for (const target of ['suspended', 'closed'] as const) {
    const c = clinics[target];
    const admin = await newPage();
    await admin.goto(process.env.E2E_CABINET_URL!);
    await admin.getByLabel('Логін').fill(`${ORG2_LOGIN}${c.suffix}`);
    await admin.getByLabel('Пароль').fill(ORG2_PASSWORD);
    await loginGate();
    await admin.getByRole('button', { name: 'Увійти' }).click();
    await expect(admin.getByRole('heading', { level: 1, name: 'Розклад' })).toBeVisible();
    await admin.getByRole('link', { name: 'Екрани' }).click();
    const board = await newPage();
    await board.goto(process.env.E2E_PLAYER_URL!);
    const code = await pairingCode(board);
    await admin.getByRole('button', { name: 'Підключити екран' }).click();
    const dialog = admin.getByRole('dialog', { name: 'Підключення екрана' });
    await dialog.getByLabel('Код з екрана').fill(code);
    await dialog.getByRole('button', { name: 'Далі' }).click();
    await dialog.getByLabel('Назва екрана').fill(`Табло ${target}`);
    await dialog.getByRole('button', { name: 'Підключити', exact: true }).click();
    await expect(dialog).toBeHidden();
    await admin.getByRole('link', { name: 'Тривоги' }).click();
    await admin.getByRole('button', { name: 'Тест червоний' }).click();
    await admin.getByRole('alertdialog').getByRole('button', { name: 'Запустити тест' }).click();
    await expect(board.locator('.alert-screen:not(.alert-clear)')).toBeVisible({ timeout: 5_000 });
    boards[target] = board;
  }

  // The operator changes the statuses.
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
  for (const target of ['suspended', 'closed'] as const) {
    await platform.goto(`${process.env.E2E_PLATFORM_URL!}#/clients`);
    await platform.getByLabel('Пошук: назва або ЄДРПОУ').fill(clinics[target].name);
    await platform.getByRole('button', { name: 'Знайти' }).click();
    await platform.getByRole('link', { name: clinics[target].name }).click();
    await platform
      .getByRole('region', { name: 'Доступи' })
      .getByRole('row')
      .nth(1)
      .getByRole('button', { name: 'Змінити статус' })
      .click();
    const dialog = platform.getByRole('dialog', { name: 'Змінити статус' });
    await dialog.getByLabel('Новий статус').selectOption(target);
    // Closing is guarded: the operator types the client's name exactly as on the card.
    if (target === 'closed')
      await dialog.getByLabel('Щоб підтвердити, введіть назву клієнта').fill(clinics[target].name);
    await dialog.getByLabel('Причина').fill('Перевірка тривог за статусом');
    await dialog.getByRole('button', { name: 'Змінити статус' }).click();
    // ADR 0038: a fresh authenticator code is asked for once; the filled form stays as it is.
    const stepUp = platform.getByRole('dialog', { name: STEP_UP_TITLE });
    if (
      await stepUp.waitFor({ state: 'visible', timeout: 3_000 }).then(
        () => true,
        () => false,
      )
    ) {
      await stepUp.getByLabel('Код із застосунку').fill(nextCode(secret));
      await platform.keyboard.press('Enter');
    }
    await expect(dialog).toBeHidden();
  }

  // Suspended: the alert stays. Closed: the warning goes within 5 s (the board may show the
  // all-clear notice for a minute, like after any alert that ends).
  const warning = (page: Page) => page.locator('.alert-screen:not(.alert-clear)');
  await expect(warning(boards.closed)).toHaveCount(0, { timeout: 8_000 });
  await expect(warning(boards.suspended)).toBeVisible();
  await expect(warning(boards.suspended)).toHaveAttribute('data-alert', 'red');
  await boards.suspended.screenshot({
    path: path.join(root, 'docs/screenshots/alerts-suspended-shown.png'),
  });
  await boards.closed.screenshot({
    path: path.join(root, 'docs/screenshots/alerts-closed-hidden.png'),
  });
});

// СА-6: the owner publishes an APK, changes the rollout and revokes it; the manager only reads.
// Uses a tiny ZIP with a manifest (not a real app). No a11y violations, no sideways scroll.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { fakeApk } from '../apps/server/src/apk/fixture.js';
import { base32Decode, totpCode, totpStep } from '../apps/server/src/platform/totp.js';
import { PLATFORM_KEY_SECRET } from './support/stack.js';
import { loginGate } from './support/login-gate.js';
import { nextCode, STEP_UP_TITLE } from './support/step-up.js';

const root = path.resolve(import.meta.dirname, '..');
const PASSWORD = 'e2e-platform-password';
const RUN = Date.now().toString(36);
const OWNER = `apk-owner-${RUN}@platform.example`;
const MANAGER = `apk-manager-${RUN}@platform.example`;
// Far above any real code, so the form asks for a confirmation (checked below).
const CODE = 2_000_000_000 - (Date.now() % 1_000_000);
const VERSION = `9.${RUN}`.slice(0, 32);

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
  await page.getByRole('link', { name: 'Android' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Android' })).toBeFocused();
}

const violations = async (page: Page) =>
  (await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id);

test.afterAll(async () => {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    await db.apkRelease.deleteMany({ where: { versionCode: CODE } });
  } finally {
    await db.$disconnect();
  }
});

test('owner publishes, changes and revokes a release; manager only reads', async ({
  page,
  browser,
}) => {
  const ownerSecret = createUser(OWNER, 'owner');
  const managerSecret = createUser(MANAGER, 'manager');
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, OWNER, ownerSecret);

  // A missing file is refused before anything is sent.
  await page.getByRole('button', { name: 'Опублікувати' }).click();
  await expect(page.getByText('Оберіть файл APK.')).toBeVisible();

  await page.getByLabel('Файл APK').setInputFiles({
    name: 'medtablo.apk',
    mimeType: 'application/vnd.android.package-archive',
    buffer: fakeApk({ seed: RUN, versionCode: CODE }),
  });
  await page.getByLabel('Назва версії').fill(VERSION);
  await page.getByLabel('Код версії (число, більший за попередній)').fill(String(CODE));
  await page.getByLabel('Розгортання, % екранів').fill('25');
  await page.getByLabel('Примітки до релізу').fill('Перевірка e2e');
  await page.getByLabel('Причина', { exact: true }).fill('Перший реліз');
  await page.getByRole('button', { name: 'Опублікувати' }).click();
  await expect(page.getByText(/набагато більший за попередній/)).toBeVisible();
  await page.getByRole('checkbox', { name: 'Так, цей код версії правильний' }).check();
  await page.getByRole('button', { name: 'Опублікувати' }).click();
  // ADR 0038: publishing needs a fresh code; the file and the form stay as they are.
  const stepUp = page.getByRole('dialog', { name: STEP_UP_TITLE });
  await expect(stepUp.getByLabel('Код із застосунку')).toBeFocused();
  await stepUp.getByLabel('Код із застосунку').fill(nextCode(ownerSecret));
  await page.keyboard.press('Enter');
  await expect(page.getByText('Реліз опубліковано')).toBeVisible();

  const row = page.getByRole('row').filter({ hasText: VERSION });
  await expect(row).toContainText('25%');
  await expect(row).toContainText('Діє');
  expect(await violations(page)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.screenshot({
    path: path.join(root, 'docs/screenshots/superadmin-apk.png'),
    fullPage: true,
  });

  // The same versionCode again is refused with a readable message.
  await page.getByLabel('Файл APK').setInputFiles({
    name: 'again.apk',
    mimeType: 'application/vnd.android.package-archive',
    buffer: fakeApk({ seed: `${RUN}-2`, versionCode: CODE }),
  });
  await page.getByLabel('Назва версії').fill(`${VERSION}b`.slice(0, 32));
  await page.getByLabel('Код версії (число, більший за попередній)').fill(String(CODE));
  await page.getByLabel('Причина', { exact: true }).fill('Дубль');
  await page.getByRole('button', { name: 'Опублікувати' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'versionCode' })).toBeVisible();

  // Change the rollout from the keyboard-reachable dialog.
  await page.getByRole('button', { name: `Змінити ${VERSION}` }).click();
  const change = page.getByRole('dialog');
  await change.getByLabel('Розгортання, % екранів').fill('100');
  await change.getByLabel('Причина').fill('Усе гаразд');
  await change.getByRole('button', { name: 'Зберегти' }).click();
  await expect(row).toContainText('100%');

  // The manager sees the list and no controls.
  const ctx = await browser.newContext();
  const mpage = await ctx.newPage();
  await signIn(mpage, MANAGER, managerSecret);
  await expect(mpage.getByRole('row').filter({ hasText: VERSION })).toBeVisible();
  await expect(mpage.getByRole('button', { name: 'Опублікувати' })).toHaveCount(0);
  await expect(mpage.getByRole('button', { name: /^Відкликати/ })).toHaveCount(0);
  await ctx.close();

  await page.getByRole('button', { name: `Відкликати ${VERSION}` }).click();
  const revoke = page.getByRole('dialog');
  await revoke.getByLabel('Причина').fill('Збій');
  await revoke.getByRole('button', { name: 'Відкликати' }).click();
  await expect(row).toContainText('Відкликано');
});

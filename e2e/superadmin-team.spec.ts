// СА-11: the owner adds a manager with a one-time link, the person sets the access up and signs in;
// disabling ends the live session at once. A manager has no «Команда» section.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { base32Decode, totpCode, totpStep } from '../apps/server/src/platform/totp.js';
import { loginGate } from './support/login-gate.js';
import { nextCode, STEP_UP_TITLE } from './support/step-up.js';
import { PLATFORM_KEY_SECRET } from './support/stack.js';

const root = path.resolve(import.meta.dirname, '..');
const PASSWORD = 'e2e-platform-password';
const RUN = Date.now().toString(36);
const OWNER = `team-owner-${RUN}@platform.example`;
const NEWCOMER = `team-new-${RUN}@platform.example`;
const shot = (name: string) => path.join(root, `docs/screenshots/superadmin-team-${name}.png`);

function createOwner(email: string): string {
  const out = execFileSync(
    process.execPath,
    ['--import', 'tsx', 'apps/server/src/platform-user-cli.ts', email, 'Власник', 'owner'],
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

async function signIn(page: Page, email: string, key: Buffer): Promise<void> {
  await page.goto(process.env.E2E_PLATFORM_URL!);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Пароль').fill(PASSWORD);
  await page.getByLabel('Код із застосунку').fill(totpCode(key, totpStep(Date.now())));
  await loginGate();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Огляд' })).toBeVisible();
}

const axe = async (page: Page) =>
  (await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id);

test('add by link, set up, sign in, disable', async ({ page, browser }) => {
  test.setTimeout(150_000);
  const secret = createOwner(OWNER);
  const other = await browser.newContext({ locale: 'uk-UA' });
  const person = await other.newPage();
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page, OWNER, base32Decode(secret));
    await page.getByRole('link', { name: 'Команда' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Команда' })).toBeVisible();

    // From the keyboard: open, fill, send, then confirm with a fresh code.
    await page.getByRole('button', { name: 'Додати співробітника' }).focus();
    await page.keyboard.press('Enter');
    const form = page.getByRole('dialog', { name: 'Новий співробітник' });
    await expect(form.getByLabel('Email')).toBeFocused();
    await page.keyboard.type(NEWCOMER);
    await page.keyboard.press('Tab');
    await page.keyboard.type('Ольга Менеджер');
    await form.getByLabel('Причина').fill('нова людина в команді');
    await form.getByRole('button', { name: /Створити/ }).click();
    const stepUp = page.getByRole('dialog', { name: STEP_UP_TITLE });
    await stepUp.getByLabel('Код із застосунку').fill(await nextCode(secret));
    await page.keyboard.press('Enter');

    const linkDialog = page.getByRole('dialog', { name: `Посилання для ${NEWCOMER}` });
    await expect(linkDialog).toBeVisible();
    const link = await linkDialog.getByLabel('Посилання для налаштування входу').inputValue();
    expect(link).toMatch(/\/setup#token=[A-Za-z0-9_-]{43}$/);
    expect(await axe(page)).toEqual([]);
    await page.screenshot({ path: shot('link') });
    await linkDialog.getByRole('button', { name: 'Готово' }).click();
    const row = page.getByRole('row', { name: new RegExp(NEWCOMER) });
    await expect(row).toContainText('Очікує налаштування');
    const table = page.getByRole('region', { name: 'Команда платформи' });
    expect(await table.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: shot('pending') });

    await person.goto(link);
    await person.getByLabel('Пароль', { exact: true }).fill(PASSWORD);
    await person.getByLabel('Повторіть пароль').fill(PASSWORD);
    await person.keyboard.press('Enter');
    const key = base32Decode(
      (await person.getByLabel('Ключ для ручного введення').innerText()).replaceAll(/\s/g, ''),
    );
    await person.getByLabel('Код із застосунку').fill(totpCode(key, totpStep(Date.now()) - 1));
    await loginGate();
    await person.keyboard.press('Enter');
    await expect(person.getByRole('heading', { name: 'Доступ активовано' })).toBeVisible();
    await signIn(person, NEWCOMER, key);
    await expect(person.getByRole('link', { name: 'Команда' })).toHaveCount(0);

    await page.reload();
    await expect(row).toContainText('Активний');
    await expect(row).not.toContainText('ще не входив');
    expect(await axe(page)).toEqual([]);
    await page.screenshot({ path: shot('list'), fullPage: true });
    await page.setViewportSize({ width: 375, height: 800 });
    await page.screenshot({ path: shot('mobile'), fullPage: true, animations: 'disabled' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      375,
    );
    await page.setViewportSize({ width: 1440, height: 900 });

    // The step-up of this session is still fresh: the reason is all that is asked.
    await row.getByRole('button', { name: `Вимкнути: ${NEWCOMER}` }).click();
    const off = page.getByRole('dialog', { name: `Вимкнути: ${NEWCOMER}` });
    await off.getByLabel('Причина').fill('перевірка');
    await off.getByRole('button', { name: 'Вимкнути' }).click();
    await expect(row).toContainText('Вимкнений');
    await expect(page.getByRole('status').filter({ hasText: 'Вимкнено' })).toBeVisible();
    await expect(row.getByRole('button', { name: `Змінити роль: ${NEWCOMER}` })).toBeFocused();
    await person.reload();
    await expect(person.getByRole('button', { name: 'Увійти' })).toBeVisible();
  } finally {
    await other.close();
  }
});

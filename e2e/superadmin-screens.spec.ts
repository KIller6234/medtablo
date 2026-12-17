// СА-5: unpair a screen from the platform. The owner confirms with a reason; the TV shows a NEW
// pairing code; the row stays; the manager has no button. The screen created here is deleted at
// the end (the stack is temporary, but a spec cleans up after itself).
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { base32Decode, totpCode, totpStep } from '../apps/server/src/platform/totp.js';
import { adminApi, pairingCode } from './support/admin-api.js';
import { loginGate } from './support/login-gate.js';
import { nextCode, STEP_UP_TITLE } from './support/step-up.js';
import { PLATFORM_KEY_SECRET } from './support/stack.js';

const root = path.resolve(import.meta.dirname, '..');
const PASSWORD = 'e2e-platform-password';
const RUN = Date.now().toString(36);
const OWNER = `scr-owner-${RUN}@platform.example`;
const MANAGER = `scr-manager-${RUN}@platform.example`;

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
}

test('owner unpairs a screen: the TV asks for a new code; the manager has no button', async ({
  page,
  browser,
}) => {
  const name = `Платформа-екран ${RUN}`;
  const ownerSecret = createUser(OWNER, 'owner');
  const managerSecret = createUser(MANAGER, 'manager');
  const api = await adminApi(process.env.E2E_ADMIN_URL!, process.env.E2E_ADMIN_URL!);
  const tv = await browser.newContext({ locale: 'uk-UA' });
  const board = await tv.newPage();
  let screenId = '';
  try {
    await board.goto(process.env.E2E_PLAYER_URL!);
    const firstCode = await pairingCode(board);
    screenId = await api.pair(firstCode, name, await api.floorId(1));
    await expect(board.locator('.pair-code')).toBeHidden();

    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page, OWNER, ownerSecret);
    await page.getByRole('link', { name: 'Екрани' }).click();
    await page.getByLabel(/Пошук/).fill(name);
    await page.keyboard.press('Enter');
    const row = page.getByRole('row', { name: new RegExp(name) });
    await expect(row).toBeVisible();

    // From the keyboard; the dialog names the screen and the client; nothing is sent without a reason.
    const button = row.getByRole('button', { name: `Відв’язати екран «${name}»` });
    await button.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(`«${name}»`);
    await expect(dialog).toContainText('покаже код підключення');
    await dialog.getByRole('button', { name: 'Відв’язати', exact: true }).click();
    await expect(dialog.getByRole('alert')).toBeVisible();
    await expect(board.locator('.pair-code')).toBeHidden();

    const axe = await new AxeBuilder({ page }).analyze();
    expect(axe.violations.map((v) => v.id)).toEqual([]);
    await page.screenshot({
      path: path.join(root, 'docs/screenshots/superadmin-screens-unpair.png'),
    });

    // Cancel changes nothing and returns the focus to the button.
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(button).toBeFocused();
    await expect(board.locator('.pair-code')).toBeHidden();

    await button.click();
    await page.getByRole('dialog').getByRole('textbox').fill('Екран переїхав до іншого кабінету');
    const done = page.waitForResponse(
      (r) =>
        r.request().method() === 'POST' &&
        r.url().endsWith(`/screens/${screenId}/unpair`) &&
        r.status() === 200,
    );
    await page.getByRole('dialog').getByRole('button', { name: 'Відв’язати', exact: true }).click();

    // ADR 0038: the session has no fresh code yet, so the one dialog asks for it, on top of the form.
    const stepUp = page.getByRole('dialog', { name: STEP_UP_TITLE });
    await expect(stepUp).toBeVisible();
    const codeField = stepUp.getByLabel('Код із застосунку');
    await expect(codeField).toBeFocused();
    await expect(codeField).toHaveAttribute('autocomplete', 'one-time-code');
    await expect(codeField).toHaveAttribute('inputmode', 'numeric');
    expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);
    await page.screenshot({ path: path.join(root, 'docs/screenshots/superadmin-step-up.png') });
    // A wrong code: the error is linked to the field, the field is empty and focused again.
    await codeField.fill('000000');
    await page.keyboard.press('Enter');
    await expect(stepUp.getByRole('alert')).toContainText('Невірний код');
    await expect(codeField).toHaveValue('');
    await expect(codeField).toBeFocused();
    await expect(codeField).toHaveAttribute('aria-describedby', /.+/);
    await expect(board.locator('.pair-code')).toBeHidden();
    await codeField.fill(nextCode(ownerSecret));
    await page.keyboard.press('Enter');
    expect((await done).status()).toBe(200);
    await expect(stepUp).toBeHidden();
    await expect(page.getByText(`Екран «${name}» відв’язано.`)).toBeVisible();
    await expect(row.getByText('Відв’язаний')).toBeVisible();
    await expect(row.getByRole('button')).toHaveCount(0);
    await expect(page.getByText(`Екран «${name}» відв’язано.`)).toBeFocused();

    // The TV loses its token at once and shows a NEW code.
    await expect(board.locator('.pair-code')).toBeVisible({ timeout: 15_000 });
    const secondCode = await pairingCode(board);
    expect(secondCode).toMatch(/^\d{6}$/);
    expect(secondCode).not.toBe(firstCode);

    // The manager sees the screen but has no action.
    const other = await browser.newContext({ locale: 'uk-UA' });
    try {
      const manager = await other.newPage();
      await manager.setViewportSize({ width: 1440, height: 900 });
      await signIn(manager, MANAGER, managerSecret);
      await manager.getByRole('link', { name: 'Екрани' }).click();
      await manager.getByLabel(/Пошук/).fill(name);
      await manager.keyboard.press('Enter');
      await expect(manager.getByRole('row', { name: new RegExp(name) })).toBeVisible();
      await expect(manager.getByRole('button', { name: /Відв’язати/ })).toHaveCount(0);
      await expect(manager.getByRole('columnheader', { name: 'Дії' })).toHaveCount(0);
    } finally {
      await other.close();
    }
  } finally {
    if (screenId) await api.deleteScreen(screenId);
    await api.dispose();
    await tv.close();
  }
});

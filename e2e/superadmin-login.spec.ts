// Superadmin sign-in (P1.8): the owner creates the user with the server command, signs in with the
// password and the authenticator code, sees the sections of the role and signs out.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { base32Decode, totpCode, totpStep } from '../apps/server/src/platform/totp.js';
import { PLATFORM_KEY_SECRET } from './support/stack.js';
import { loginGate } from './support/login-gate.js';

const root = path.resolve(import.meta.dirname, '..');
const EMAIL = 'owner@platform.example';
const PASSWORD = 'e2e-platform-password';

/** Runs the real command and returns the TOTP secret it printed. */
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

const violations = async (page: Page) =>
  (await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id);

test('sign in with a code, see the sections, sign out, keyboard only', async ({ page }) => {
  const secret = createOwner();
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(process.env.E2E_PLATFORM_URL!);

  const email = page.getByLabel('Email');
  await expect(email).toBeFocused();
  await expect(page).toHaveTitle('Вхід — МедТабло суперадмінка');
  expect(await violations(page)).toEqual([]);
  await page.screenshot({ path: path.join(root, 'docs/screenshots/superadmin-login.png') });
  // ADR 0027: no indexing, no clinic branding, a quiet way to the cabinet sign-in.
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  expect(new URL(page.url()).pathname).toBe('/admin/');
  await expect(page.getByRole('link', { name: 'Вхід для закладів' })).toHaveAttribute(
    'href',
    '/organization/login',
  );

  await page.keyboard.type(EMAIL);
  await page.keyboard.press('Tab');
  await page.keyboard.type(PASSWORD);
  await page.keyboard.press('Tab');
  await page.keyboard.type(totpCode(base32Decode(secret), totpStep(Date.now())));
  await loginGate();
  await page.keyboard.press('Enter');

  await expect(page.getByRole('heading', { level: 1, name: 'Огляд' })).toBeFocused();
  await page.getByRole('navigation').getByRole('link', { name: 'Клієнти' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Клієнти' })).toBeFocused();
  await expect(page).toHaveTitle('Клієнти — МедТабло суперадмінка');
  const nav = page.getByRole('navigation', { name: 'Розділи' });
  await expect(nav.getByRole('link')).toHaveText([
    'Огляд',
    'Клієнти',
    'Продукти',
    'Екрани',
    'Android',
    'Моніторинг',
    'Команда',
    'Журнал',
  ]);
  await nav.getByRole('link', { name: 'Журнал' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Журнал' })).toBeFocused();
  expect(await violations(page)).toEqual([]);

  const cookie = (await page.context().cookies(`${new URL(page.url()).origin}/api/platform/`)).find(
    (c) => c.name === 'medtablo_platform',
  );
  expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Strict' });

  // The session survives a reload.
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Журнал' })).toBeVisible();
  await page.screenshot({ path: path.join(root, 'docs/screenshots/superadmin-shell.png') });

  // The drawer on a phone: focus goes in and stays in, Escape and the current link give it back.
  await page.setViewportSize({ width: 375, height: 700 });
  const menu = page.getByRole('button', { name: 'Меню' });
  await menu.click();
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
  await expect(nav.getByRole('link', { name: 'Огляд' })).toBeFocused();
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('header, main'))).toBe(
      false,
    );
  }
  // The backdrop covers the whole viewport, not only the first screen of the page.
  const box = await page.locator('[class*="backdrop"]').boundingBox();
  expect(box).toMatchObject({ x: 0, y: 0, width: 375, height: 700 });
  await page.screenshot({ path: path.join(root, 'docs/screenshots/superadmin-menu-open-375.png') });
  await page.keyboard.press('Escape');
  await expect(menu).toBeFocused();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await menu.click();
  await nav.getByRole('link', { name: 'Журнал' }).click();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('heading', { level: 1, name: 'Журнал' })).toBeFocused();
  await page.setViewportSize({ width: 1280, height: 720 });

  await page.getByRole('button', { name: 'Вийти' }).click();
  await expect(page.getByLabel('Email')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Email')).toBeVisible();
});

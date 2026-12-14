// First superadmin (ADR 0023): the server command prints a one-time link, the page takes the token
// out of the address, the person sets a password and binds an authenticator, then signs in.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { base32Decode, totpCode, totpStep } from '../apps/server/src/platform/totp.js';
import { PLATFORM_KEY_SECRET } from './support/stack.js';
import { loginGate } from './support/login-gate.js';

const root = path.resolve(import.meta.dirname, '..');
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const EMAIL = `first-${RUN}@platform.example`;
const PASSWORD = 'e2e-first-superadmin-password';

const run = (args: string[]) =>
  spawnSync(
    process.execPath,
    ['--import', 'tsx', 'apps/server/src/platform-superadmin-cli.ts', ...args],
    {
      cwd: root,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        DATABASE_URL: process.env.E2E_DATABASE_URL,
        PLATFORM_KEY_SECRET,
        PLATFORM_ORIGINS: process.env.E2E_SUPERADMIN_URL,
      },
    },
  );

test('the command, the one-time link, the password and the authenticator, then sign in', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  // The stack may already hold an owner (other specs), so --force is what makes this one possible;
  // the plain refusal is proven by the unit tests and checked again just below.
  const issued = run(['--email', EMAIL.toUpperCase(), '--force']);
  expect(issued.status, issued.stderr).toBe(0);
  const link = /http\S+\/setup#token=[A-Za-z0-9_-]{43}/.exec(issued.stdout)?.[0];
  if (!link) throw new Error('the command printed no link');
  expect(issued.stderr).not.toContain('token=');

  const again = run(['--email', `other-${RUN}@platform.example`]);
  expect(again.status).toBe(3);
  expect(again.stdout).not.toContain('token=');

  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  await page.goto(link);
  await expect(page.getByText(EMAIL)).toBeVisible();
  expect(page.url()).not.toContain('token');
  expect(page.url()).not.toContain('#');
  expect(page.url().endsWith('/setup')).toBe(true);
  await expect(page).toHaveTitle('Налаштування доступу — МедТабло суперадмінка');
  expect(requests.some((u) => u.includes('/api/platform/auth/me'))).toBe(false);
  expect(requests.filter((u) => u.includes('/api/')).every((u) => !u.includes('token'))).toBe(true);

  await expect(page.getByLabel('Пароль', { exact: true })).toBeFocused();
  expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);
  await page.screenshot({
    path: path.join(root, 'docs/screenshots/superadmin-setup-password.png'),
  });

  // Keyboard only: password, repeat, Enter.
  await page.keyboard.type(PASSWORD);
  await page.keyboard.press('Tab');
  await page.keyboard.type(PASSWORD);
  await page.keyboard.press('Enter');

  const qr = page.getByRole('img', { name: 'QR-код для застосунку-автентифікатора' });
  await expect(qr).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  const secret = (await page.getByLabel('Ключ для ручного введення').innerText()).replaceAll(
    /\s/g,
    '',
  );
  expect(secret).toMatch(/^[A-Z2-7]{32}$/);
  expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);
  await page.screenshot({ path: path.join(root, 'docs/screenshots/superadmin-setup-totp.png') });

  const key = base32Decode(secret);
  await page.getByLabel('Код із застосунку').fill('000000');
  await loginGate();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toContainText('Невірний код');
  await expect(page.getByLabel('Код із застосунку')).toBeFocused();

  await page.keyboard.type(totpCode(key, totpStep(Date.now())));
  await loginGate();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Доступ активовано' })).toBeFocused();
  await page.screenshot({ path: path.join(root, 'docs/screenshots/superadmin-setup-done.png') });

  // The same link is dead now.
  // A fragment-only change would not reload the page, so leave it first.
  await page.goto('about:blank');
  await page.goto(link);
  await expect(page.getByRole('alert')).toContainText('недійсне');
  expect(page.url().endsWith('/setup')).toBe(true);

  // The account works: password plus the next code (the confirmed one is spent).
  await page.goto(process.env.E2E_PLATFORM_URL!);
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Пароль').fill(PASSWORD);
  await page.getByLabel('Код із застосунку').fill(totpCode(key, totpStep(Date.now()) + 1));
  await loginGate();
  await page.getByRole('button', { name: 'Увійти' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Огляд' })).toBeVisible();
});

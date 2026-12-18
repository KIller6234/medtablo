// Platform staff for the e2e specs: create a user through the CLI (it prints the TOTP secret) and
// sign in through the real form. Every sign-in goes through `loginGate` (shared rate limit).
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { base32Decode, totpCode, totpStep } from '../../apps/server/src/platform/totp.js';
import { loginGate } from './login-gate.js';
import { PLATFORM_KEY_SECRET } from './stack.js';

const root = path.resolve(import.meta.dirname, '..', '..');
export const STAFF_PASSWORD = 'e2e-platform-password';

export function createStaff(email: string, role: 'owner' | 'manager'): string {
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
        PLATFORM_USER_PASSWORD: STAFF_PASSWORD,
      },
    },
  );
  const secret = /Secret: ([A-Z2-7]+)/.exec(out)?.[1];
  if (!secret) throw new Error('the command printed no secret');
  return secret;
}

/** Signs in and opens the clients list. */
export async function signInToClients(page: Page, email: string, secret: string): Promise<void> {
  await page.goto(process.env.E2E_PLATFORM_URL!);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Пароль').fill(STAFF_PASSWORD);
  await page
    .getByLabel('Код із застосунку')
    .fill(totpCode(base32Decode(secret), totpStep(Date.now())));
  await loginGate();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Огляд' })).toBeFocused();
  await page.getByRole('navigation').getByRole('link', { name: 'Клієнти' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Клієнти' })).toBeFocused();
}

/** Opens a client card from the list by the exact name. */
export async function openClient(page: Page, name: string): Promise<void> {
  await page.getByLabel('Пошук: назва або ЄДРПОУ').fill(name);
  await page.keyboard.press('Enter');
  await page.getByRole('link', { name, exact: true }).click();
  await expect(page.getByRole('heading', { level: 2, name })).toBeFocused();
}

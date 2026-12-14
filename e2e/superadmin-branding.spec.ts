// СА-17 in a real browser: the branding section of the client card (upload a PNG, refuse SVG and
// an oversized file, keyboard use).
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { png } from '../apps/server/src/logo/fixtures.js';
import { base32Decode, totpCode, totpStep } from '../apps/server/src/platform/totp.js';
import { createSecondOrg } from './support/second-org.js';
import { PLATFORM_KEY_SECRET } from './support/stack.js';
import { loginGate } from './support/login-gate.js';

const root = path.resolve(import.meta.dirname, '..');
const EMAIL = 'branding-owner@platform.example';
const PASSWORD = 'e2e-platform-password';
const SUFFIX = '-brand';
const CLINIC = `Другий заклад (e2e)${SUFFIX}`;

test.beforeAll(async () => {
  await createSecondOrg(5, SUFFIX);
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

test('branding of a client card: PNG accepted, SVG and a big file refused, keyboard', async ({
  page,
}) => {
  const secret = createOwner();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(process.env.E2E_PLATFORM_URL!);
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Пароль').fill(PASSWORD);
  await page
    .getByLabel('Код із застосунку')
    .fill(totpCode(base32Decode(secret), totpStep(Date.now())));
  await loginGate();
  await page.keyboard.press('Enter');
  await page.getByRole('navigation').getByRole('link', { name: 'Клієнти' }).click();
  await page.getByRole('link', { name: CLINIC }).click();

  await page.getByRole('button', { name: 'Показати брендування' }).press('Enter');
  const logoButton = page.getByRole('button', { name: 'Змінити логотип' });
  await expect(logoButton).toBeVisible();

  // Keyboard: open the dialog, the focus lands inside it, Esc closes it and returns the focus.
  await logoButton.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Змінити логотип' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Файл логотипа')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(logoButton).toBeFocused();

  const open = async () => {
    await logoButton.press('Enter');
    await expect(dialog).toBeVisible();
    return dialog.getByLabel('Файл логотипа');
  };
  const send = async (reason: string) => {
    await dialog.getByLabel('Причина').fill(reason);
    // The reason is a textarea: Tab moves to the submit button, Enter presses it.
    await page.keyboard.press('Tab');
    await expect(dialog.locator('button[type=submit]')).toBeFocused();
    await page.keyboard.press('Enter');
  };

  // SVG: refused in the dialog, nothing is sent.
  const input = await open();
  await input.setInputFiles({
    name: 'logo.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>'),
  });
  await send('Перевірка SVG');
  await expect(dialog.getByText('Виберіть PNG, JPEG або WebP до 1 МБ')).toBeVisible();
  await expect(dialog).toBeVisible();

  // An SVG renamed to .png with a PNG type: the server decides from the bytes.
  await input.setInputFiles({
    name: 'logo.png',
    mimeType: 'image/png',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
  });
  await send('SVG під виглядом PNG');
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(dialog).toBeVisible();

  // Oversized.
  await input.setInputFiles({
    name: 'big.png',
    mimeType: 'image/png',
    buffer: Buffer.alloc(1100 * 1024, 1),
  });
  await send('Завеликий файл');
  await expect(dialog.getByText('Виберіть PNG, JPEG або WebP до 1 МБ')).toBeVisible();
  await page.screenshot({
    path: path.join(root, 'docs/screenshots/superadmin-branding-refused.png'),
  });

  // A real PNG.
  await input.setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: png(120, 40) });
  await send('Логотип від замовника');
  await expect(dialog).toBeHidden();
  const img = page.getByRole('img', { name: 'Поточний логотип клієнта' });
  await expect(img).toBeVisible();
  await expect
    .poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth))
    .toBe(120);
  await page.screenshot({ path: path.join(root, 'docs/screenshots/superadmin-branding.png') });

  // The fields dialog by keyboard.
  await page.getByRole('button', { name: 'Змінити назву й колір' }).press('Enter');
  const fields = page.getByRole('dialog', { name: 'Змінити назву й колір' });
  await fields.getByLabel('Колір бренду').fill('red');
  await fields.getByLabel('Причина').fill('Колір');
  await fields.getByRole('button', { name: 'Зберегти' }).press('Enter');
  await expect(fields.getByText('Колір записується так: #0b4f8a')).toBeVisible();
  await fields.getByLabel('Колір бренду').fill('#0b4f8a');
  await fields.getByRole('button', { name: 'Зберегти' }).press('Enter');
  await expect(fields).toBeHidden();
  await expect(page.getByText('#0b4f8a')).toBeVisible();
});

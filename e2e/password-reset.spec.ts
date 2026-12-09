// P1.17 (ADR 0022): «Забули пароль?». The request answers the same for any identifier. The e-mail is
// not readable from the dev stack's log level, so the spec plants the one-time token the way the
// server stores it (a SHA-256 hash) and follows the real page from there.
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import argon2 from 'argon2';
import { expect, test } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { loginGate } from './support/login-gate.js';
import { createSecondOrg, type SecondOrg } from './support/second-org.js';

const root = path.resolve(import.meta.dirname, '..');
const shot = (name: string) => path.join(root, 'docs/screenshots', name);
const RUN = Date.now().toString(36);
const LOGIN = `reset-user-${RUN}`;
const OLD = 'e2e-Old-Password-12345';
const NEW = 'e2e-New-Password-12345';
const adminUrl = () => process.env.E2E_ADMIN_URL!;

let org: SecondOrg;
let userId = '';

test.beforeAll(async () => {
  org = await createSecondOrg(9, `_reset${RUN}`);
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    await db.user.deleteMany({ where: { organizationId: org.id } });
    userId = (
      await db.user.create({
        data: {
          organizationId: org.id,
          login: LOGIN,
          role: 'admin',
          email: `reset-${RUN}@example.org`,
          passwordHash: await argon2.hash(OLD, { type: argon2.argon2id }),
        },
      })
    ).id;
  } finally {
    await db.$disconnect();
  }
});
test.afterAll(async () => {
  await org.remove();
});

async function plantToken(over: { expiresAt?: Date } = {}): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    await db.passwordResetToken.create({
      data: {
        organizationId: org.id,
        userId,
        tokenHash: createHash('sha256').update(token).digest('hex'),
        expiresAt: over.expiresAt ?? new Date(Date.now() + 3_600_000),
      },
    });
  } finally {
    await db.$disconnect();
  }
  return token;
}

test('forgot password: the same answer for anyone, a link sets a new password once', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(adminUrl());
  await page.getByRole('button', { name: 'Забули пароль?' }).click();
  const field = page.getByLabel('Логін або пошта');
  await expect(field).toBeFocused();
  await page.getByRole('button', { name: 'Надіслати посилання' }).click();
  await expect(page.getByRole('alert')).toHaveText('Введіть логін або пошту');
  await page.screenshot({ path: shot('admin-forgot-password.png') });
  expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);

  // A known login and an unknown one get exactly the same words.
  const answers: string[] = [];
  for (const identifier of [LOGIN, `nobody-${RUN}`]) {
    await field.fill(identifier);
    await page.keyboard.press('Enter');
    const status = page.getByRole('status').filter({ hasText: 'Якщо такий обліковий запис існує' });
    await expect(status).toBeVisible();
    answers.push((await status.textContent()) ?? '');
    await page.getByRole('button', { name: 'Повернутися до входу' }).click();
    await page.getByRole('button', { name: 'Забули пароль?' }).click();
  }
  expect(answers[0]).toBe(answers[1]);

  // The link of the mail: the token leaves the address bar, short passwords are refused.
  const token = await plantToken();
  await page.goto(`${adminUrl()}/admin/reset-password#token=${token}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Новий пароль' })).toBeVisible();
  expect(page.url()).not.toContain('token=');
  await expect(page.getByLabel('Пароль', { exact: true })).toBeFocused();
  await page.getByLabel('Пароль', { exact: true }).fill('short');
  await page.getByLabel('Пароль ще раз').fill('short');
  await page.getByRole('button', { name: 'Зберегти пароль' }).click();
  await expect(page.getByRole('alert')).toHaveText('Пароль: щонайменше 10 символів.');
  await page.screenshot({ path: shot('admin-reset-password.png') });
  expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);
  await page.getByLabel('Пароль', { exact: true }).fill(NEW);
  await page.getByLabel('Пароль ще раз').fill(NEW);
  await page.getByRole('button', { name: 'Зберегти пароль' }).click();
  await expect(page.getByRole('status')).toHaveText(
    'Пароль змінено. Тепер можна увійти з новим паролем.',
  );

  // The new password signs in, the old one does not, the link is spent.
  await loginGate();
  await page.goto(adminUrl());
  await page.getByLabel('Логін').fill(LOGIN);
  await page.getByLabel('Пароль').fill(OLD);
  await page.getByLabel('Пароль').press('Enter');
  await expect(page.getByRole('alert')).toHaveText('Невірний логін або пароль');
  await page.getByLabel('Пароль').fill(NEW);
  await page.getByLabel('Пароль').press('Enter');
  await expect(page.getByRole('link', { name: 'Розклад' })).toBeVisible();

  await page.context().clearCookies();
  await page.goto(`${adminUrl()}/admin/reset-password#token=${token}`);
  await page.getByLabel('Пароль', { exact: true }).fill(`${NEW}x`);
  await page.getByLabel('Пароль ще раз').fill(`${NEW}x`);
  await page.getByRole('button', { name: 'Зберегти пароль' }).click();
  await expect(page.getByRole('heading', { name: 'Посилання недійсне' })).toBeVisible();

  // An expired link is refused the same way.
  const lapsed = await plantToken({ expiresAt: new Date(Date.now() + 1500) });
  await page.waitForTimeout(1700);
  await page.goto(adminUrl()); // a mailed link always opens a fresh page
  await page.goto(`${adminUrl()}/admin/reset-password#token=${lapsed}`);
  await page.getByLabel('Пароль', { exact: true }).fill(`${NEW}y`);
  await page.getByLabel('Пароль ще раз').fill(`${NEW}y`);
  await page.getByRole('button', { name: 'Зберегти пароль' }).click();
  await expect(page.getByRole('heading', { name: 'Посилання недійсне' })).toBeVisible();
});

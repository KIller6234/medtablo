// R2.1 (ADR 0028): the link of the confirmation mail. The mail itself is not readable from the dev
// stack (nothing is sent), so the spec plants the one-time token the way the server stores it (a
// SHA-256 hash) and follows the real page from there. The stack runs with REQUIRE_VERIFIED_EMAIL
// off: an unconfirmed user works as before and only sees the note in the list of users.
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
const LOGIN = `verify-user-${RUN}`;
const PASSWORD = 'e2e-Verify-Password-12345';
const cabinetUrl = () => process.env.E2E_CABINET_URL!;

let org: SecondOrg;
let userId = '';

test.beforeAll(async () => {
  org = await createSecondOrg(10, `_verify${RUN}`);
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    await db.user.deleteMany({ where: { organizationId: org.id } });
    userId = (
      await db.user.create({
        data: {
          organizationId: org.id,
          login: LOGIN,
          role: 'admin',
          email: `verify-${RUN}@example.org`,
          passwordHash: await argon2.hash(PASSWORD, { type: argon2.argon2id }),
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

/** Stores the hash of a new token on the user, as the server does; returns the token. */
async function plantToken(ms = 3_600_000): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    await db.user.update({
      where: { id: userId },
      data: {
        emailVerifyTokenHash: createHash('sha256').update(token).digest('hex'),
        emailVerifyExpiresAt: new Date(Date.now() + ms),
      },
    });
  } finally {
    await db.$disconnect();
  }
  return token;
}

test('an unconfirmed user works as before; the mailed link confirms once; bad links say so', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await loginGate();
  await page.goto(cabinetUrl());
  await page.getByLabel('Логін').fill(LOGIN);
  await page.getByLabel('Пароль', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Пароль', { exact: true }).press('Enter');
  // The flag is off: the cabinet works, and no "confirm" notice stands in the way.
  await expect(page.getByRole('link', { name: 'Розклад' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Підтвердіть пошту' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Користувачі' }).click();
  const row = page.getByRole('row').filter({ hasText: LOGIN });
  await expect(row.getByText('Пошта не підтверджена')).toBeVisible();

  // The link of the mail: the token leaves the address bar, the answer is in words.
  const token = await plantToken();
  await page.goto(`${cabinetUrl()}verify-email#token=${token}`);
  const heading = page.getByRole('heading', { level: 1, name: 'Підтвердження пошти' });
  await expect(heading).toBeVisible();
  await expect(page.getByRole('status')).toHaveText(/Пошту підтверджено/);
  expect(page.url()).not.toContain('token=');
  await expect(heading).toBeFocused();
  await page.screenshot({ path: shot('admin-verify-email.png') });
  expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);
  // The link is reachable and usable from the keyboard.
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'До входу' })).toBeFocused();

  // The same link again, an expired one and a stranger's one: the same understandable answer.
  const invalid = /Посилання недійсне, прострочене або вже використане/;
  await page.goto(cabinetUrl());
  await page.goto(`${cabinetUrl()}verify-email#token=${token}`);
  await expect(page.getByText(invalid)).toBeVisible();
  const lapsed = await plantToken(1500);
  await page.waitForTimeout(1700);
  await page.goto(cabinetUrl());
  await page.goto(`${cabinetUrl()}verify-email#token=${lapsed}`);
  await expect(page.getByText(invalid)).toBeVisible();
  await page.goto(cabinetUrl());
  await page.goto(`${cabinetUrl()}verify-email#token=${randomBytes(32).toString('base64url')}`);
  await expect(page.getByText(invalid)).toBeVisible();
  await page.goto(cabinetUrl());
  await page.goto(`${cabinetUrl()}verify-email`);
  await expect(page.getByText(invalid)).toBeVisible();

  // After the confirmation the note is gone from the list.
  await page.goto(cabinetUrl());
  await page.getByRole('link', { name: 'Користувачі' }).click();
  await expect(page.getByRole('row').filter({ hasText: LOGIN })).toBeVisible();
  await expect(page.getByText('Пошта не підтверджена')).toHaveCount(0);
});

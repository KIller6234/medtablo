// The client card (commit 5d5004c): a "Табло" row with the board link, the permanent cabinet address,
// and no short address when none was typed.
import { expect, test } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { createSecondOrg, type SecondOrg } from './support/second-org.js';
import { createStaff, openClient, signInToClients } from './support/platform-session.js';

const EMAIL = 'card-owner@platform.example';
const RUN = Date.now().toString(36);
const NAME = `Клієнт з адресами ${RUN}`;
let org: SecondOrg;
let secret: string;

test.beforeAll(async () => {
  org = await createSecondOrg(11, `_addr${RUN}`);
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    await db.organization.update({ where: { id: org.id }, data: { name: NAME } });
  } finally {
    await db.$disconnect();
  }
  secret = createStaff(EMAIL, 'owner');
});

test('card shows the board row and the permanent address, and no short address', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signInToClients(page, EMAIL, secret);
  await openClient(page, NAME);

  const permanent = page.locator('div', { hasText: /^Постійна адреса:/ }).last();
  const board = page.locator('div', { hasText: /^Табло \(екран підключається кодом\):/ }).last();
  const cabinetUrl = (await permanent.locator('code').innerText()).trim();
  expect(cabinetUrl).toMatch(/\/organization\/[0-9a-f-]{36}$/);
  const boardUrl = (await board.locator('code').innerText()).trim();
  // Without VITE_BOARD_URL the board is the root of the cabinet's origin.
  expect(boardUrl).toBe(new URL('/', cabinetUrl).href);
  expect(boardUrl).toBe(`${new URL(process.env.E2E_ADMIN_URL!).origin}/`);

  await page.getByRole('button', { name: 'Копіювати: Табло (екран підключається кодом)' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(boardUrl);
  await expect(page.getByText('Адресу скопійовано')).toBeVisible();

  // The addresses block has exactly two rows; "Коротка адреса" exists only as a limits form field.
  await expect(page.locator('code')).toHaveCount(2);
  await expect(page.locator('div', { hasText: /^Коротка адреса:/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Копіювати: Коротка адреса/ })).toHaveCount(0);
});

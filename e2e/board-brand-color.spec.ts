// Commit 2e3189a: the brand colour set on the platform paints the top bar of a paired board, the
// text on it is black or white (whichever reads), and a later change reaches the open board.
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { adminApi, pairingCode, type AdminApi } from './support/admin-api.js';
import { createStaff, openClient, signInToClients } from './support/platform-session.js';
import { DEMO_ORG_ID } from '../apps/server/src/seed.js';

const root = path.resolve(import.meta.dirname, '..');
const EMAIL = 'brand-owner@platform.example';
const DEMO_NAME = 'Дитяча поліклініка';
let api: AdminApi;
let screenId = '';
let secret: string;
let before: string | null = null;

const withDb = async <T>(fn: (db: ReturnType<typeof createPrisma>) => Promise<T>) => {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    return await fn(db);
  } finally {
    await db.$disconnect();
  }
};

test.beforeAll(async () => {
  api = await adminApi(process.env.E2E_API_URL!, process.env.E2E_ADMIN_URL!);
  before = await withDb(
    async (db) =>
      (await db.organization.findUniqueOrThrow({ where: { id: DEMO_ORG_ID } })).brandColor,
  );
  await withDb((db) =>
    db.organization.update({ where: { id: DEMO_ORG_ID }, data: { brandColor: null } }),
  );
  secret = createStaff(EMAIL, 'owner');
});
test.afterAll(async () => {
  if (screenId) await api.deleteScreen(screenId).catch(() => {});
  await withDb((db) =>
    db.organization.update({ where: { id: DEMO_ORG_ID }, data: { brandColor: before } }),
  ).catch(() => {});
  await api.dispose();
});

test('brand colour from the platform paints the board header and follows a change', async ({
  page,
  browser,
}) => {
  const ctx = await browser.newContext({
    locale: 'uk-UA',
    viewport: { width: 1920, height: 1080 },
  });
  const board = await ctx.newPage();
  try {
    await board.goto(process.env.E2E_PLAYER_URL!);
    screenId = await api.pair(await pairingCode(board), 'Колір бренду', null);
    const header = board.locator('header.bh');
    await expect(header).toBeVisible({ timeout: 15_000 });
    // No colour: the default header (no inline background).
    await expect(header).not.toHaveAttribute('style', /background/);

    await page.setViewportSize({ width: 1440, height: 1000 });
    await signInToClients(page, EMAIL, secret);
    await openClient(page, DEMO_NAME);
    await page.getByRole('button', { name: 'Показати брендування' }).press('Enter');

    const setColor = async (color: string, reason: string) => {
      await page.getByRole('button', { name: 'Змінити назву й колір' }).press('Enter');
      const fields = page.getByRole('dialog', { name: 'Змінити назву й колір' });
      await fields.getByLabel('Колір бренду').fill(color);
      await fields.getByLabel('Причина').fill(reason);
      await fields.getByRole('button', { name: 'Зберегти' }).press('Enter');
      await expect(fields).toBeHidden();
    };

    // Dark colour: white text, within the realtime budget.
    await setColor('#0b4f8a', 'Бренд: синій');
    await expect(header).toHaveCSS('background-color', 'rgb(11, 79, 138)', { timeout: 10_000 });
    await expect(header).toHaveCSS('color', 'rgb(255, 255, 255)');
    await board.screenshot({ path: path.join(root, 'docs/screenshots/board-brand-color-e2e.png') });

    // Light colour: black text.
    await setColor('#ffd966', 'Бренд: жовтий');
    await expect(header).toHaveCSS('background-color', 'rgb(255, 217, 102)', { timeout: 10_000 });
    await expect(header).toHaveCSS('color', 'rgb(0, 0, 0)');

    // Only the bar is painted: the page body keeps its own background.
    const bodyBg = await board.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(bodyBg).not.toBe('rgb(255, 217, 102)');

    // Never a style from a bad value: the platform refuses it.
    await page.getByRole('button', { name: 'Змінити назву й колір' }).press('Enter');
    const fields = page.getByRole('dialog', { name: 'Змінити назву й колір' });
    await fields.getByLabel('Колір бренду').fill('red; background:url(x)');
    await fields.getByLabel('Причина').fill('Погане значення');
    await fields.getByRole('button', { name: 'Зберегти' }).press('Enter');
    await expect(fields.getByText('Колір записується так: #0b4f8a')).toBeVisible();
    await expect(header).toHaveCSS('background-color', 'rgb(255, 217, 102)');
  } finally {
    await ctx.close();
  }
});

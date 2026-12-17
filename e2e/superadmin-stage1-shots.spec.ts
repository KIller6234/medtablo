// Stage 1 review of the superadmin shell: every screen at 375 / 1024 / 1440 with axe, the mobile card
// view of the tables, the choice box that must not open a card, and the loading and error states.
// Writes docs/screenshots/superadmin-<screen>-<width>.png (these names replace the 8.12 ones).
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { base32Decode, totpCode, totpStep } from '../apps/server/src/platform/totp.js';
import { adminApi, pairingCode } from './support/admin-api.js';
import { loginGate } from './support/login-gate.js';
import { PLATFORM_KEY_SECRET } from './support/stack.js';

const root = path.resolve(import.meta.dirname, '..');
const RUN = Date.now().toString(36);
const EMAIL = `shots-owner-${RUN}@platform.example`;
const PASSWORD = 'e2e-platform-password';
const WIDTHS = [375, 1024, 1440] as const;
const LONG =
  'Комунальне некомерційне підприємство «Міська клінічна лікарня швидкої медичної допомоги імені Героїв Небесної Сотні»';
const SCREEN = `Табло приймальні ${RUN}`;

function createOwner(): string {
  const out = execFileSync(
    process.execPath,
    ['--import', 'tsx', 'apps/server/src/platform-user-cli.ts', EMAIL, 'Оператор Олена', 'owner'],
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

const api = (page: Page, method: string, url: string, body: unknown) =>
  page.evaluate(
    async ([m, u, b]) => {
      const res = await fetch(u as string, {
        method: m as string,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(b),
      });
      return { status: res.status, body: (await res.json()) as Record<string, string> };
    },
    [method, url, body] as const,
  );

/** Axe must find nothing; the page never scrolls sideways; then the picture of the whole page. */
async function snap(page: Page, name: string, width: number, whole = true): Promise<void> {
  const violations = (await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id);
  expect(violations, `${name} at ${width}`).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
    `${name} at ${width} scrolls sideways`,
  ).toBeLessThanOrEqual(0);
  const file = path.join(root, `docs/screenshots/superadmin-${name}-${width}.png`);
  if (!whole) return void (await page.screenshot({ path: file }));
  // The side panel is as tall as the window: make the window as tall as the page for the picture.
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width, height: Math.min(Math.max(height, 700), 6000) });
  await page.screenshot({ path: file });
  await page.setViewportSize({ width, height: 900 });
}

test('stage 1: every screen at three widths, card view, choice box, loading and error', async ({
  page,
  browser,
}) => {
  test.setTimeout(420_000);
  const base = process.env.E2E_PLATFORM_URL!;
  const secret = createOwner();
  const admin = await adminApi(process.env.E2E_ADMIN_URL!, process.env.E2E_ADMIN_URL!);
  const tv = await browser.newContext({ locale: 'uk-UA' });
  const board = await tv.newPage();
  let screenId = '';
  try {
    await board.goto(process.env.E2E_PLAYER_URL!);
    screenId = await admin.pair(await pairingCode(board), SCREEN, await admin.floorId(1));

    // The sign-in page at 375.
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto(base);
    await expect(page.getByLabel('Email')).toBeVisible();
    await snap(page, 'login', 375, false);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByLabel('Email').fill(EMAIL);
    await page.getByLabel('Пароль').fill(PASSWORD);
    await page
      .getByLabel('Код із застосунку')
      .fill(totpCode(base32Decode(secret), totpStep(Date.now())));
    await loginGate();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Огляд' })).toBeFocused();

    // Data: a client with a long name, a branch, a subscription; a second client without access.
    const made = await api(page, 'POST', '/api/platform/clients', {
      name: LONG,
      edrpou: '40123456',
      region: 10,
      reason: 'shots',
    });
    expect(made.status).toBe(201);
    const id = made.body.id!;
    await api(page, 'POST', `/api/platform/clients/${id}/branches`, {
      name: 'Амбулаторія с. Гора',
      address: 'вул. Лікарняна, 5',
      reason: 'shots',
    });
    const grant = await api(page, 'POST', `/api/platform/clients/${id}/entitlements`, {
      productCode: 'medical',
      planId: null,
      kind: 'subscription',
      status: 'active',
      startsOn: '2026-12-01',
      endsOn: '2099-01-31',
      limits: { screens: 3, branches: 2, users: 5 },
      options: ['queue'],
      branchIds: [],
      priceKop: 125_050,
      discountPct: 0,
      note: 'Договір № 7',
      reason: 'shots',
    });
    expect(grant.status).toBe(201);
    expect(
      (
        await api(page, 'POST', '/api/platform/clients', {
          name: 'Поліклініка № 2',
          region: 3,
          reason: 'shots',
        })
      ).status,
    ).toBe(201);

    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      const go = async (hash: string, heading: string, level = 1) => {
        await page.goto(`${base}#/${hash}`);
        await expect(page.getByRole('heading', { level, name: heading })).toBeVisible();
        await page.waitForLoadState('networkidle');
      };

      await go('dashboard', 'Огляд');
      await expect(
        page.getByRole('heading', { name: 'Клієнти за статусом доступу' }),
      ).toBeVisible();
      await snap(page, 'overview', width);

      // Clients: choose a row with the mouse on the box itself: the card must not open.
      await go('clients', 'Клієнти');
      await expect(page.getByRole('link', { name: LONG })).toBeVisible();
      await page.getByRole('checkbox', { name: /Вибрати клієнта: Поліклініка № 2/ }).click();
      await expect(page).toHaveURL(/#\/clients$/);
      await expect(page.getByText('Вибрано: 1', { exact: true })).toBeVisible();
      await snap(page, 'clients', width);
      if (width === 375) {
        // The card view: the title of each column is printed before the value, nothing scrolls.
        const first = page.locator('tbody tr').first();
        await expect(first.locator('td[data-label="ЄДРПОУ"]')).toBeVisible();
        const box = await page.locator('[role="region"]').filter({ has: page.locator('table') });
        expect(
          await box.first().evaluate((el) => el.scrollWidth - el.clientWidth),
          'the list does not scroll sideways at 375',
        ).toBeLessThanOrEqual(0);
      }

      await go('clients/new', 'Новий клієнт', 2);
      await snap(page, 'clients-new', width);

      // The card: the access block with the schedule note, the history with its own scroll.
      await go(`clients/${id}`, LONG, 2);
      await expect(page.getByRole('heading', { name: 'Історія змін' })).toBeVisible();
      await snap(page, 'client-card', width);

      await page.getByRole('button', { name: 'Продовжити', exact: true }).first().click();
      await expect(page.getByRole('dialog', { name: 'Продовжити доступ' })).toBeVisible();
      await page.getByLabel('3 місяці').check();
      await page.getByLabel('Коментар').fill('Рахунок № 12');
      await snap(page, 'dialog-extend', width, false);
      await page.keyboard.press('Escape');

      await page.getByRole('button', { name: 'Змінити статус' }).first().click();
      const status = page.getByRole('dialog', { name: 'Змінити статус' });
      await expect(status).toBeVisible();
      await status.getByLabel('Новий статус').selectOption('suspended');
      await status.getByLabel('Причина').fill('Не надійшла оплата');
      await snap(page, 'dialog-status', width, false);
      await page.keyboard.press('Escape');

      await go(`clients/${id}/grant`, 'Видати доступ', 2);
      await page.getByLabel('Продукт').selectOption('medical');
      await page.getByLabel('Вибрані філії').check();
      await page.getByRole('button', { name: 'Видати доступ' }).click();
      await expect(page.getByText(/Виберіть хоча б одну філію/)).toBeVisible();
      await snap(page, 'grant', width);

      await go('screens', 'Екрани');
      await page.getByLabel(/Пошук/).fill(SCREEN);
      await page.keyboard.press('Enter');
      await expect(page.getByText(SCREEN).first()).toBeVisible();
      await snap(page, 'screens', width);
      await page.getByRole('button', { name: `Відв’язати екран «${SCREEN}»` }).click();
      await expect(page.getByRole('dialog')).toContainText('покаже код підключення');
      await page
        .getByRole('dialog')
        .getByLabel('Причина')
        .fill('Екран переїхав до іншого кабінету');
      await snap(page, 'screens-unpair', width, false);
      // No fresh code on this session yet: the confirmation dialog is asked for on top of the form.
      await page
        .getByRole('dialog')
        .getByRole('button', { name: 'Відв’язати', exact: true })
        .click();
      const stepUp = page.getByRole('dialog', { name: 'Підтвердіть кодом із застосунку' });
      await expect(stepUp).toBeVisible();
      await snap(page, 'step-up', width, false);
      await page.keyboard.press('Escape');
      await expect(stepUp).toBeHidden();
      await page.keyboard.press('Escape');

      await go('products', 'Продукти');
      await snap(page, 'products', width);

      await go('apk', 'Android');
      await expect(page.getByText('Файл не обрано')).toBeVisible();
      await snap(page, 'android', width);

      await go('monitoring', 'Моніторинг');
      await expect(page.getByRole('checkbox', { name: 'Автооновлення' })).toBeChecked();
      await snap(page, 'monitoring', width);

      await go('journal', 'Журнал');
      await snap(page, 'journal', width);

      // Loading and error of a list.
      const list = /\/api\/platform\/clients\?/;
      let release = () => {};
      const gate = new Promise<void>((resolve) => (release = resolve));
      await page.route(list, async (route) => {
        await gate;
        await route.continue().catch(() => {});
      });
      await page.goto(`${base}#/clients?search=load`);
      await expect(page.getByText('Завантаження…').first()).toBeVisible();
      await snap(page, 'state-loading', width, false);
      release();
      await page.unroute(list);
      await page.route(list, (route) =>
        route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { code: 'internal', message: 'Сервер тимчасово недоступний' },
          }),
        }),
      );
      await page.goto(`${base}#/clients?search=fail`);
      await expect(page.getByRole('alert')).toContainText('Сервер тимчасово недоступний');
      await snap(page, 'state-error', width, false);
      await page.unroute(list);
    }
  } finally {
    if (screenId) await admin.deleteScreen(screenId);
    await admin.dispose();
    await tv.close();
  }
});

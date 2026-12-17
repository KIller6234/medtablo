// СА-7: the monitoring page. Both roles see it in the menu; it shows the services, the time of the
// last check and no path or secret; refresh works from the keyboard; no a11y violations; no sideways
// scroll at 1920x1080 and at 1024x600.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { base32Decode, totpCode, totpStep } from '../apps/server/src/platform/totp.js';
import { PLATFORM_KEY_SECRET } from './support/stack.js';
import { loginGate } from './support/login-gate.js';

const root = path.resolve(import.meta.dirname, '..');
const PASSWORD = 'e2e-platform-password';
const RUN = Date.now().toString(36);
const OWNER = `mon-owner-${RUN}@platform.example`;
const MANAGER = `mon-manager-${RUN}@platform.example`;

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

const violations = async (page: Page) =>
  (await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id);
const noSidewaysScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test('owner: the page from the menu, a keyboard refresh, no secrets, accessible', async ({
  page,
}) => {
  const secret = createUser(OWNER, 'owner');
  await page.setViewportSize({ width: 1920, height: 1080 });
  await signIn(page, OWNER, secret);

  await page.getByRole('link', { name: 'Моніторинг' }).click();
  const heading = page.getByRole('heading', { level: 1, name: 'Моніторинг' });
  await expect(heading).toBeFocused();
  await expect(page).toHaveTitle('Моніторинг — МедТабло суперадмінка');

  const services = page.getByRole('region', { name: 'Стан сервісів' });
  for (const name of [
    'База даних',
    'Щоденна задача статусів',
    'Опитування тривог',
    'Екрани',
    'Диск',
    'Бекап бази',
    'Сповіщення',
  ]) {
    await expect(services.getByText(name, { exact: true })).toBeVisible();
  }
  await expect(page.getByText(/Остання перевірка:/)).toBeVisible();
  await expect(page.getByRole('region', { name: 'Проблеми' })).toBeVisible();

  const body = (await page.locator('body').innerText()).toLowerCase();
  expect(body).not.toMatch(/\/home\/|\/var\/|\/tmp\/|bearer|token/);

  // Refresh by the keyboard: the page keeps its content while it reloads.
  const refreshed = page.waitForResponse(
    (r) => r.url().endsWith('/api/platform/monitoring') && r.request().method() === 'GET',
  );
  await page.getByRole('button', { name: 'Оновити' }).focus();
  await page.keyboard.press('Enter');
  expect((await refreshed).status()).toBe(200);
  await expect(services).toBeVisible();
  // The manual refresh is announced to a screen reader (the 30 second one is not).
  await expect(page.getByRole('status').filter({ hasText: /Оновлено о \d{2}:\d{2}/ })).toHaveCount(
    1,
  );

  expect(await violations(page)).toEqual([]);
  expect(await noSidewaysScroll(page)).toBe(true);
  await page.screenshot({
    path: path.join(root, 'docs/screenshots/superadmin-monitoring.png'),
    fullPage: true,
  });

  await page.setViewportSize({ width: 1024, height: 600 });
  await expect(services).toBeVisible();
  expect(await violations(page)).toEqual([]);
  expect(await noSidewaysScroll(page)).toBe(true);
});

test('manager: sees the same page; a failed refresh keeps the last data and says so', async ({
  page,
}) => {
  const secret = createUser(MANAGER, 'manager');
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, MANAGER, secret);
  await page.getByRole('link', { name: 'Моніторинг' }).click();
  const services = page.getByRole('region', { name: 'Стан сервісів' });
  await expect(services).toBeVisible();

  await page.route('**/api/platform/monitoring', (route) => route.abort('failed'));
  await page.getByRole('button', { name: 'Оновити' }).click();
  await expect(page.getByRole('alert')).toContainText('Не вдалося оновити дані');
  await expect(services).toBeVisible();
  expect(await violations(page)).toEqual([]);

  await page.unroute('**/api/platform/monitoring');
  await page.getByRole('button', { name: 'Оновити' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

// СА-1: the dashboard is the first page after sign-in. It shows statuses, expiring accesses, screens,
// services and (for the owner only) the journal; every figure links to its list; no a11y violations;
// no sideways scroll at 1920x1080 and at 1024x600.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { base32Decode, totpCode, totpStep } from '../apps/server/src/platform/totp.js';
import { PLATFORM_KEY_SECRET } from './support/stack.js';
import { loginGate } from './support/login-gate.js';

const root = path.resolve(import.meta.dirname, '..');
const PASSWORD = 'e2e-platform-password';
const RUN = Date.now().toString(36);
const OWNER = `dash-owner-${RUN}@platform.example`;
const MANAGER = `dash-manager-${RUN}@platform.example`;
const CLIENT = `Дашборд-клініка ${RUN} ${'з дуже довгою назвою закладу '.repeat(3)}`.trim();
const ORG = `org_e2e_dash_${RUN}`;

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

async function seed(): Promise<void> {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    const now = Date.now();
    await db.organization.create({ data: { id: ORG, name: CLIENT, region: 10 } });
    await db.entitlement.create({
      data: {
        organizationId: ORG,
        productCode: 'medical',
        limits: { screens: 2, branches: 1, users: 3 },
        startsAt: new Date(now - 10 * 86_400_000),
        endsAt: new Date(now + 3 * 86_400_000),
        status: 'active',
        createdBy: 'system',
      },
    });
    await db.screen.createMany({
      data: [
        {
          organizationId: ORG,
          name: 'Хол',
          tokenHash: `dash-on-${RUN}`,
          lastSeenAt: new Date(now),
        },
        {
          organizationId: ORG,
          name: 'Коридор',
          tokenHash: `dash-off-${RUN}`,
          lastSeenAt: new Date(now - 3_600_000),
        },
      ],
    });
    await db.auditLog.create({
      data: {
        organizationId: ORG,
        actorType: 'platform',
        actor: OWNER,
        action: 'entitlement.extend',
        reason: `Оплата ${RUN}`,
        before: { endsOn: '2026-12-01' },
        after: { endsOn: '2027-01-01' },
        ip: '203.0.113.9',
      },
    });
  } finally {
    await db.$disconnect();
  }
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

test('owner: the dashboard after sign-in', async ({ page }) => {
  const secret = createUser(OWNER, 'owner');
  await seed();
  await page.setViewportSize({ width: 1920, height: 1080 });
  await signIn(page, OWNER, secret);
  await expect(page).toHaveTitle('Огляд — МедТабло суперадмінка');

  const clients = page.getByRole('list', { name: 'Клієнти за статусом доступу' });
  await expect(clients.getByRole('link', { name: /Активний/ })).toBeVisible();

  const expiring = page.getByRole('table', { name: 'Найближчі завершення доступів' });
  const row = expiring.getByRole('row').filter({ hasText: CLIENT });
  await expect(row).toBeVisible();
  await expect(row).toContainText('3 дн.');
  // A long name is shown whole.
  const link = row.getByRole('link');
  expect(await link.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);

  const services = page.getByRole('region', { name: 'Стан сервісів' });
  await expect(services.getByText('База даних')).toBeVisible();

  const events = page.getByRole('table', { name: 'Події журналу' });
  await expect(events.getByRole('row').filter({ hasText: `Оплата ${RUN}` })).toBeVisible();
  // The values and the address of the journal row are not on the page.
  await expect(page.getByText('203.0.113.9')).toHaveCount(0);

  expect(await violations(page)).toEqual([]);
  expect(await noSidewaysScroll(page)).toBe(true);
  await page.screenshot({
    path: path.join(root, 'docs/screenshots/superadmin-dashboard.png'),
    fullPage: true,
  });

  await page.setViewportSize({ width: 1024, height: 600 });
  await expect(expiring).toBeVisible();
  expect(await violations(page)).toEqual([]);
  expect(await noSidewaysScroll(page)).toBe(true);
  await page.screenshot({
    path: path.join(root, 'docs/screenshots/superadmin-dashboard-1024.png'),
    fullPage: true,
  });

  // A link goes to the list with the filter; the client link opens the card.
  await clients.getByRole('link', { name: /Активний/ }).focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/clients\?status=active/);
  await expect(page.getByRole('heading', { level: 1, name: 'Клієнти' })).toBeFocused();
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1, name: 'Огляд' })).toBeVisible();
  await page.getByRole('link', { name: 'На зв’язку' }).first().click();
  await expect(page).toHaveURL(/#\/screens\?status=online/);
});

test('manager: the same page without the journal', async ({ page }) => {
  const secret = createUser(MANAGER, 'manager');
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, MANAGER, secret);
  await expect(page.getByRole('region', { name: 'Стан сервісів' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Останні події журналу' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Журнал' })).toHaveCount(0);
  expect(await violations(page)).toEqual([]);
});

// СА-17: the owner brands the sign-in page of the clinic; `/organization/<slug>` shows it and lets in only
// that clinic's users.
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { png } from '../apps/server/src/logo/fixtures.js';
import { DEMO_ORG_ID } from '../apps/server/src/seed.js';
import { adminApi } from './support/admin-api.js';
import { loginGate } from './support/login-gate.js';
import {
  createSecondOrg,
  ORG2_LOGIN,
  ORG2_PASSWORD,
  type SecondOrg,
} from './support/second-org.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';

const root = path.resolve(import.meta.dirname, '..');
const SLUG = 'miska-likarnia-3';
const NAME =
  'Комунальне некомерційне підприємство «Міська клінічна лікарня № 3» Деснянського району';
const adminUrl = () => process.env.E2E_ADMIN_URL!;
const cabinetUrl = () => process.env.E2E_CABINET_URL!;

let second: SecondOrg;

async function setDemo(data: object, role: 'owner' | 'admin') {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    await db.organization.update({ where: { id: DEMO_ORG_ID }, data });
    await db.user.update({ where: { login: ADMIN_LOGIN }, data: { role } });
    await db.organizationLogo.deleteMany({ where: { organizationId: DEMO_ORG_ID } });
  } finally {
    await db.$disconnect();
  }
}

test.beforeAll(async () => {
  second = await createSecondOrg(5, '_brand');
  await setDemo({ slug: SLUG, displayName: null, brandColor: null }, 'owner');
});
test.afterAll(async () => {
  await setDemo({ slug: null, displayName: null, brandColor: null }, 'admin');
  await second.remove();
});

async function signIn(page: Page, login: string, password: string) {
  await page.getByLabel('Логін').fill(login);
  await page.getByLabel('Пароль').fill(password);
  await loginGate();
  await page.getByLabel('Пароль').press('Enter');
}

test('the owner brands the page; it shows the clinic and refuses a foreign user', async ({
  page,
  browser,
}) => {
  const api = await adminApi(process.env.E2E_API_URL!, adminUrl());
  try {
    const put = await api.ctx.put('/api/settings/organization/logo', {
      data: png(240, 80),
      headers: { 'content-type': 'image/png' },
    });
    expect(put.status()).toBe(200);
  } finally {
    await api.dispose();
  }

  // The owner sets the name and the colour on the «Вигляд» tab, by keyboard.
  await page.goto(cabinetUrl());
  await signIn(page, ADMIN_LOGIN, ADMIN_PASSWORD);
  await expect(page.getByRole('heading', { level: 1, name: 'Розклад' })).toBeVisible();
  await page.getByRole('link', { name: 'Вигляд' }).click();
  await page.getByLabel('Відображувана назва').fill(NAME);
  await page.getByLabel('Колір бренду').fill('#0F766E');
  await page.getByLabel('Колір бренду').press('Enter');
  await expect(page.getByText('Оформлення збережено.')).toBeVisible();

  const ctx = await browser.newContext({ locale: 'uk-UA', viewport: { width: 1280, height: 800 } });
  try {
    const visitor = await ctx.newPage();
    await visitor.goto(`${cabinetUrl()}${SLUG}`);
    await expect(visitor.getByText(NAME)).toBeVisible();
    await expect(visitor).toHaveTitle(`Вхід — ${NAME}`);
    await expect(visitor.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
    await expect
      .poll(() => visitor.locator('main img').evaluate((i: HTMLImageElement) => i.naturalWidth))
      .toBe(240);
    const button = visitor.getByRole('button', { name: 'Увійти' });
    await expect(button).toHaveCSS('background-color', 'rgb(15, 118, 110)');
    await expect(button).toHaveCSS('color', 'rgb(255, 255, 255)');
    expect((await new AxeBuilder({ page: visitor }).analyze()).violations.map((v) => v.id)).toEqual(
      [],
    );
    await visitor.screenshot({ path: path.join(root, 'docs/screenshots/clinic-login.png') });

    // Narrow screen: the long name wraps, nothing scrolls sideways.
    await visitor.setViewportSize({ width: 375, height: 700 });
    expect(
      await visitor.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
    await visitor.setViewportSize({ width: 1280, height: 800 });

    // A user of another clinic, with the right password: the same words as a wrong one.
    await signIn(visitor, `${ORG2_LOGIN}_brand`, ORG2_PASSWORD);
    await expect(visitor.getByRole('alert')).toHaveText('Невірний логін або пароль');

    // The clinic's own user gets in and stays under the clinic address.
    await signIn(visitor, ADMIN_LOGIN, ADMIN_PASSWORD);
    await expect(visitor.getByRole('heading', { level: 1, name: 'Розклад' })).toBeVisible();
    await visitor.getByRole('link', { name: 'Екрани' }).click();
    await expect(visitor).toHaveURL(`${cabinetUrl()}${SLUG}#/screens`);
  } finally {
    await ctx.close();
  }

  // An unknown address is the ordinary sign-in page, where the foreign user signs in as usual.
  const other = await browser.newContext({ locale: 'uk-UA' });
  try {
    const visitor = await other.newPage();
    await visitor.goto(`${cabinetUrl()}no-such-clinic`);
    await expect(visitor.getByText('МедТабло', { exact: true })).toBeVisible();
    await expect(visitor).toHaveTitle('Вхід — МедТабло');
    // `/organization/login` is the general page too (the link of the superadmin sign-in leads here).
    await visitor.goto(`${cabinetUrl()}login`);
    await expect(visitor.getByText('МедТабло', { exact: true })).toBeVisible();
    await expect(visitor).toHaveTitle('Вхід — МедТабло');
    await signIn(visitor, `${ORG2_LOGIN}_brand`, ORG2_PASSWORD);
    await expect(visitor.getByRole('heading', { level: 1, name: 'Розклад' })).toBeVisible();
  } finally {
    await other.close();
  }
});

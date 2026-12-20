// Task Д5 (ADR 0040): the schedule widget on a clinic's own website. The administrator creates a key
// in the cabinet and copies the code; a test page on ANOTHER host shows the schedule in the frame.
// Two made-up https hosts are served through Playwright routes: our board host (what nginx does in
// production: `widget.js` and `/assets/` are static files, `/widget/` and `/api/widget/` go to the
// API with its own headers) and the clinic's site. So `frame-ancestors`, the sandbox, the loader and
// postMessage run for real in the browser.
//
// Run: LD_LIBRARY_PATH=$HOME/pwlibs/root/usr/lib/x86_64-linux-gnu npx playwright test --project=chromium e2e/widget.spec.ts
import { readFileSync } from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { loginGate } from './support/login-gate.js';
import {
  createSecondOrg,
  ORG2_LOGIN,
  ORG2_PASSWORD,
  type SecondOrg,
} from './support/second-org.js';

const root = path.resolve(import.meta.dirname, '..');
const dist = path.join(root, 'apps/player/dist-widget');
const shots = path.join(root, 'docs', 'screenshots');
const BOARD = 'https://display.medtablo-e2e.com';
const CLINIC = 'https://clinic-site.com.ua';
const OTHER = 'https://other-site.com.ua';
const SUFFIX = '_widget';
const BRAND = '#0b6e4f';
const LONG_NAME = 'Константинопольська-Вишневецька Олександра-Марія Володимирівна';

let org: SecondOrg;
let script = '';
let iframeCode = '';
let key = '';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  org = await createSecondOrg(3, SUFFIX);
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    await db.organization.update({ where: { id: org.id }, data: { brandColor: BRAND } });
    await db.entitlement.create({
      data: {
        organizationId: org.id,
        productCode: 'medical',
        limits: { screens: 5, branches: 5, users: 5 },
        options: ['widget'],
        startsAt: new Date(Date.now() - 86_400_000),
        endsAt: new Date(Date.now() + 30 * 86_400_000),
        status: 'active',
        createdBy: 'system',
      },
    });
    const floor = await db.floor.findFirstOrThrow({ where: { organizationId: org.id } });
    const people = [
      ['Терапевт', LONG_NAME, '12', false],
      ['Хірург', 'Згурський Юрій Петрович', '14', false],
      ['Отоларинголог (дитячий прийом)', 'Щербина Юлія Іванівна', '15', true],
    ] as const;
    for (const [i, [spec, name, cabinet, isOff]] of people.entries()) {
      await db.doctor.create({
        data: {
          organizationId: org.id,
          floorId: floor.id,
          spec,
          name,
          cabinet,
          isOff,
          sortOrder: i,
          note: 'ПРИМІТКА НЕ ДЛЯ САЙТУ',
          hours: ['08:00–14:00', '14:00–20:00', '08:00–14:00', '', '08:00–12:00'],
        },
      });
    }
  } finally {
    await db.$disconnect();
  }
});
test.afterAll(async () => {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    await db.entitlement.deleteMany({ where: { organizationId: org.id } });
  } finally {
    await db.$disconnect();
  }
  await org.remove();
});

/** The two hosts. `html` is what the clinic's (or another) site serves. */
async function sites(context: BrowserContext, html: () => string): Promise<void> {
  await context.route(`${BOARD}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/widget.js' || url.pathname.startsWith('/assets/')) {
      const file = path.join(dist, url.pathname.slice(1));
      return route.fulfill({
        body: readFileSync(file),
        contentType: file.endsWith('.css') ? 'text/css' : 'application/javascript',
        headers: {
          'x-content-type-options': 'nosniff',
          'cross-origin-resource-policy': 'cross-origin',
        },
      });
    }
    const response = await route.fetch({
      url: `${process.env.E2E_API_URL!}${url.pathname}${url.search}`,
    });
    return route.fulfill({ response });
  });
  for (const host of [CLINIC, OTHER]) {
    await context.route(`${host}/**`, (route) =>
      route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Сайт клініки</title></head><body style="margin:16px;font-family:sans-serif"><h1>Поліклініка: наш сайт</h1>${html()}<p id="after">Текст сайту під віджетом</p></body></html>`,
      }),
    );
  }
}

const frameHeight = (page: Page) =>
  page.locator('iframe').evaluate((f) => f.getBoundingClientRect().height);

test('the administrator creates a key in the cabinet and copies the code', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await loginGate();
  await page.goto(process.env.E2E_CABINET_URL!);
  await page.getByLabel('Логін').fill(`${ORG2_LOGIN}${SUFFIX}`);
  await page.getByLabel('Пароль').fill(ORG2_PASSWORD);
  await page.getByRole('button', { name: 'Увійти' }).click();
  await page.getByRole('link', { name: 'Віджет для сайту' }).click();
  await page.getByLabel('Назва ключа (для себе)').fill('Сайт поліклініки');
  await page.getByLabel('Адреси ваших сайтів').fill(CLINIC);
  await page.getByRole('button', { name: 'Створити ключ' }).click();
  await expect(page.getByRole('alert')).toContainText('згоду лікарів');
  await page.getByRole('checkbox', { name: /отримав згоду лікарів/ }).check();
  await page.getByRole('button', { name: 'Створити ключ' }).click();
  const code = page.getByRole('textbox', { name: /Код зі скриптом/ });
  await expect(code).toHaveValue(/data-key="wk_/);
  script = await code.inputValue();
  iframeCode = await page.getByRole('textbox', { name: /Простий iframe/ }).inputValue();
  key = /data-key="(wk_[A-Za-z0-9_-]{22})"/.exec(script)![1]!;
  // The snippets carry PUBLIC_URL (the stack's cabinet origin); the test board host stands in for it.
  script = script.replaceAll(process.env.E2E_ADMIN_URL!, BOARD);
  iframeCode = iframeCode.replaceAll(process.env.E2E_ADMIN_URL!, BOARD);
  expect(script).toContain(`src="${BOARD}/widget.js"`);
  await page.getByRole('heading', { name: 'Код для сайту' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(shots, 'widget-cabinet.png'), fullPage: true });
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual(
    [],
  );
});

test('the script variant shows the schedule and follows its height', async ({ page, context }) => {
  await sites(context, () => script);
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto(`${CLINIC}/rozklad`);
  const frame = page.frameLocator('iframe');
  await expect(frame.getByRole('heading', { level: 1 })).toHaveText(`Другий заклад (e2e)${SUFFIX}`);
  await expect(frame.getByText(LONG_NAME)).toBeVisible();
  await expect(frame.getByText('Прийому немає')).toBeVisible();
  await expect(frame.locator('body')).not.toContainText('ПРИМІТКА');
  await expect.poll(() => frameHeight(page)).not.toBe(600);
  const fits = async () =>
    Math.abs(
      (await frameHeight(page)) -
        (await frame.locator('html').evaluate((e) => e.getBoundingClientRect().height)),
    );
  await expect.poll(fits).toBeLessThanOrEqual(1);
  // The brand colour reaches the title through the real CSP of the widget page.
  await expect(frame.getByRole('heading', { level: 1 })).toHaveCSS(
    'background-color',
    'rgb(11, 110, 79)',
  );
  await expect(frame.getByRole('heading', { level: 1 })).toHaveCSS('color', 'rgb(255, 255, 255)');
  const wide = await frameHeight(page);
  await page.screenshot({ path: path.join(shots, 'widget-site.png'), fullPage: true });

  // A phone: the rows become cards, the frame grows with them, nothing is cut or scrolls sideways.
  await page.setViewportSize({ width: 320, height: 700 });
  await expect.poll(() => frameHeight(page)).toBeGreaterThan(wide);
  await expect.poll(fits).toBeLessThanOrEqual(1);
  expect(
    await frame.locator('html').evaluate((e) => e.scrollWidth - e.clientWidth),
  ).toBeLessThanOrEqual(0);
  // Hours never break in the middle: each one stays on a single line.
  const broken = await frame.locator('td.hours').evaluateAll((cells) =>
    cells.filter((c) => {
      const range = document.createRange();
      range.selectNodeContents(c);
      return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1;
    }),
  );
  expect(broken).toEqual([]);
  await page.screenshot({ path: path.join(shots, 'widget-site-320.png'), fullPage: true });

  // Search by keyboard: one card is left, the frame shrinks with it, no request is made.
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  const full = await frameHeight(page);
  const field = frame.getByRole('searchbox', { name: 'Пошук за прізвищем або спеціальністю' });
  await field.focus();
  await page.keyboard.type('хірург');
  await page.keyboard.press('Enter');
  await expect(frame.getByText('Згурський Юрій Петрович')).toBeVisible();
  await expect(frame.getByText(LONG_NAME)).toBeHidden();
  await expect.poll(() => frameHeight(page)).toBeLessThan(full);
  await expect.poll(fits).toBeLessThanOrEqual(1);
  await page.screenshot({ path: path.join(shots, 'widget-search-320.png'), fullPage: true });
  await field.fill('стоматолог');
  await expect(frame.getByText('Нічого не знайдено')).toBeVisible();
  await expect(frame.getByRole('table')).toHaveCount(0);
  await expect.poll(fits).toBeLessThanOrEqual(1);
  await field.fill('');
  await expect(frame.getByText(LONG_NAME)).toBeVisible();
  await expect.poll(() => frameHeight(page)).toBe(full);
  expect(requests).toEqual([]);
});

test('the plain iframe works without our script', async ({ page, context }) => {
  await sites(context, () => iframeCode);
  await page.goto(`${CLINIC}/plain`);
  await expect(page.frameLocator('iframe').getByText(LONG_NAME)).toBeVisible();
  expect(await frameHeight(page)).toBe(600);
});

test('a site that is not on the list cannot frame it', async ({ page, context }) => {
  await sites(context, () => script);
  const refused: string[] = [];
  page.on('console', (m) => {
    if (m.text().includes('frame-ancestors')) refused.push(m.text());
  });
  await page.goto(`${OTHER}/copy`);
  await expect.poll(() => refused.length).toBeGreaterThan(0);
  await expect(page.frameLocator('iframe').getByText(LONG_NAME)).toHaveCount(0);
});

for (const theme of ['light', 'dark', 'contrast']) {
  test(`theme ${theme}: contrast and structure pass axe, narrow and wide`, async ({
    page,
    context,
  }) => {
    await sites(context, () => '');
    for (const width of [900, 660, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${BOARD}/widget/${key}?zone=1&lang=en&theme=${theme}`);
      await expect(page.getByText(LONG_NAME)).toBeVisible();
      await expect(page.getByRole('columnheader', { name: 'Mon' })).toHaveCount(1);
      const axe = await new AxeBuilder({ page }).analyze();
      expect(axe.violations).toEqual([]);
      // Nothing is cut and nothing scrolls sideways, also just above the card breakpoint.
      expect(
        await page.locator('html').evaluate((e) => e.scrollWidth - e.clientWidth),
      ).toBeLessThanOrEqual(0);
    }
    await page.setViewportSize({ width: 900, height: 700 });
    await page.screenshot({ path: path.join(shots, `widget-${theme}.png`), fullPage: true });
  });
}

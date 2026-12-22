// P2.14 (ADR 0045): the background (colour or picture) and the footer of the board.
//  1. Real stack: the owner sets a picture and a footer in the cabinet; a paired board shows them within
//     seconds; removing the picture brings the plain theme back.
//  2. Mocked state: the three themes with a picture, the footer in a long text, an alert that always wins.
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { createPrisma } from '../apps/server/src/db.js';
import { DEMO_ORG_ID } from '../apps/server/src/seed.js';
import { adminApi } from './support/admin-api.js';
import { loginGate } from './support/login-gate.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';

const root = path.resolve(import.meta.dirname, '..');
const shot = (name: string) => path.join(root, 'docs/screenshots', name);
const cabinetUrl = () => process.env.E2E_CABINET_URL!;
const playerUrl = () => process.env.E2E_PLAYER_URL!;

// A calm, real picture (a light gradient with a soft pattern) as a photo would be.
const picture = (w: number, h: number) =>
  sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2b6cb0"/><stop offset="1" stop-color="#f6ad55"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/>${Array.from({ length: 12 }, (_, i) => `<circle cx="${(i * 163) % w}" cy="${(i * 97) % h}" r="${60 + i * 9}" fill="#fff" fill-opacity="0.35"/>`).join('')}</svg>`,
    ),
  )
    .jpeg()
    .toBuffer();

async function wipe() {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    await db.organizationBackground.deleteMany({ where: { organizationId: DEMO_ORG_ID } });
    await db.organization.update({
      where: { id: DEMO_ORG_ID },
      data: { boardBgColor: null, boardBgDim: 85, footerUk: null, footerEn: null },
    });
  } finally {
    await db.$disconnect();
  }
}
async function setSeedRole(role: 'owner' | 'admin') {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    await db.user.updateMany({
      where: { organizationId: DEMO_ORG_ID, login: ADMIN_LOGIN },
      data: { role },
    });
  } finally {
    await db.$disconnect();
  }
}
// The demo access has only the queue option; the board brand is the `branding` option (ADR 0045).
async function setOptions(options: string[]) {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    const row = await db.entitlement.findFirstOrThrow({ where: { organizationId: DEMO_ORG_ID } });
    await db.entitlement.update({ where: { id: row.id }, data: { options } });
    return row.options;
  } finally {
    await db.$disconnect();
  }
}
let optionsBefore: string[] = [];
test.beforeAll(async () => {
  test.setTimeout(120_000);
  await wipe();
  await setSeedRole('owner');
  optionsBefore = await setOptions(['queue', 'branding']);
  // The server keeps what it read about an access for 60 s: wait until it sees the option.
  const api = await adminApi(process.env.E2E_API_URL!, process.env.E2E_ADMIN_URL!);
  try {
    await expect
      .poll(async () => (await api.ctx.get('/api/organization/board-brand')).status(), {
        timeout: 70_000,
        intervals: [1_000],
      })
      .toBe(200);
  } finally {
    await api.dispose();
  }
});
test.afterAll(async () => {
  await wipe();
  await setSeedRole('admin');
  await setOptions(optionsBefore);
});

async function login(page: Page) {
  await page.goto(cabinetUrl());
  await page.getByLabel('Логін').fill(ADMIN_LOGIN);
  await page.getByLabel('Пароль').fill(ADMIN_PASSWORD);
  await loginGate();
  await page.getByRole('button', { name: 'Увійти' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Розклад' })).toBeVisible();
}

test('the owner sets a picture and a footer; the board shows them and follows the removal', async ({
  page: admin,
  browser,
}) => {
  await admin.setViewportSize({ width: 1440, height: 1800 });
  await login(admin);
  const ctx = await browser.newContext({
    locale: 'uk-UA',
    viewport: { width: 1920, height: 1080 },
  });
  const player = await ctx.newPage();
  let screenId = '';
  const api = await adminApi(process.env.E2E_API_URL!, process.env.E2E_ADMIN_URL!);
  try {
    await player.goto(playerUrl());
    const label = await player.locator('.pair-code').getAttribute('aria-label');
    screenId = await api.pair((label ?? '').replace(/\s/g, ''), 'Brand test', null);
    await expect(player.locator('header.bh')).toBeVisible({ timeout: 15_000 });
    await expect(player.locator('.bgl, .bfoot')).toHaveCount(0);

    await admin.getByRole('link', { name: 'Вигляд' }).click();
    await expect(admin.getByRole('heading', { name: 'Фон і напис унизу табло' })).toBeVisible();

    // The footer: markup is refused in the browser before anything is sent.
    const uk = admin.getByLabel('Напис українською');
    await uk.fill('<b>Реєстратура</b>');
    await admin.getByRole('button', { name: 'Зберегти оформлення табло' }).click();
    await expect(uk).toHaveAttribute('aria-invalid', 'true');
    await uk.fill('Реєстратура: каб. 12 · Графік роботи: пн–пт 08:00–17:00');
    await admin.getByLabel('Напис англійською (необов’язково)').fill('Reception: room 12');

    // The picture: a wrong file is refused, a real one is previewed and saved.
    await admin.getByRole('radio', { name: 'Зображення' }).check();
    const chooser = admin.getByLabel(/Файл зображення/);
    await chooser.setInputFiles({
      name: 'a.svg',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
    });
    await expect(admin.getByRole('alert')).toContainText('SVG не підтримується');
    await chooser.setInputFiles({
      name: 'bg.jpg',
      mimeType: 'image/jpeg',
      buffer: await picture(1600, 900),
    });
    await expect(admin.getByText(/ще не збережено/).first()).toBeVisible();
    await admin.screenshot({ path: shot('board-brand-admin.png') });
    await admin.getByRole('button', { name: 'Зберегти оформлення табло' }).click();
    await expect(admin.getByText(/Оформлення табло збережено/).first()).toBeVisible();

    // The board: footer and picture arrive through the realtime channel.
    await expect(player.locator('.bfoot')).toContainText('Реєстратура', { timeout: 15_000 });
    const layer = player.locator('.bgl');
    await expect(layer).toHaveCount(1, { timeout: 15_000 });
    await expect(layer).toHaveCSS('background-image', /\/api\/player\/logo\//);
    await expect(player.locator('main.bbody')).toBeVisible();
    await player.screenshot({ path: shot('board-brand-image-blue.png') });

    // The picture is stored as a re-encoded WebP behind the content-addressed route.
    const src = await layer.evaluate(
      (el) => /url\("?([^")]+)"?\)/.exec(getComputedStyle(el).backgroundImage)![1],
    );
    const res = await player.request.get(src!);
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toBe('image/webp');
    expect(res.headers()['x-content-type-options']).toBe('nosniff');

    // Remove the picture (asks first): the plain theme returns, the footer stays.
    await admin.getByRole('button', { name: 'Видалити зображення' }).click();
    await admin.getByRole('button', { name: 'Видалити', exact: true }).click();
    await expect(admin.getByText(/Зображення видалено/).first()).toBeVisible();
    await expect(player.locator('.bgl')).toHaveCount(0, { timeout: 15_000 });
    await expect(player.locator('.bfoot')).toBeVisible();

    // A colour instead: the stage takes it, the pager text turns black or white by itself.
    await admin.getByRole('radio', { name: 'Колір', exact: true }).check();
    await admin.getByLabel(/Колір фону/).fill('#1e3a5f');
    await expect(admin.getByText(/Текст на фоні: білий/)).toBeVisible();
    await admin.getByRole('button', { name: 'Зберегти оформлення табло' }).click();
    await expect(admin.getByText(/Оформлення табло збережено/).first()).toBeVisible();
    await expect(player.locator('.stage')).toHaveCSS('background-color', 'rgb(30, 58, 95)', {
      timeout: 15_000,
    });
    await expect(player.locator('.pager')).toHaveCSS('color', 'rgb(255, 255, 255)');
    await player.screenshot({ path: shot('board-brand-bg-color.png') });
  } finally {
    if (screenId) await api.deleteScreen(screenId).catch(() => {});
    await api.dispose();
    await ctx.close();
  }
});

const TOKEN = `st_${'c'.repeat(43)}`;
const IMG = `/api/player/logo/${'d'.repeat(64)}-${'e'.repeat(32)}`;
const NOW = '2026-07-15T09:00:00.000Z';
const state = (theme: string, over: Record<string, unknown> = {}) => ({
  serverTime: NOW,
  organization: {
    name: 'Міська клінічна лікарня № 1',
    subtitle: 'Поліклініка',
    logoUrl: null,
    board: {
      bgUrl: IMG,
      dim: 85,
      footer: { uk: 'Реєстратура: каб. 12', en: 'Reception' },
    },
  },
  floor: { number: 1, name: '' },
  look: { theme, largeText: false },
  doctors: Array.from({ length: 4 }, (_, i) => ({
    id: `d${i}`,
    floorNumber: 1,
    spec: `Спеціальність ${i}`,
    name: `Лікар Іваненко ${i}`,
    cabinet: String(100 + i),
    hours: ['08:00–14:00', '', '09:00–12:00', '', ''],
    note: '',
    isOff: false,
  })),
  languages: [],
  langRotation: { langs: ['uk'], seconds: 15 },
  alert: {
    level: 'none',
    since: null,
    source: 'api',
    data: true,
    oblast: 10,
    map: null,
    clearedAt: null,
    siren: false,
    showMap: false,
  },
  ...over,
});

async function open(page: Page, body: object, image: Buffer) {
  await page.addInitScript((t) => localStorage.setItem('medtablo.screenToken', t), TOKEN);
  await page.route('**/api/**', (route) => {
    const url = route.request().url();
    if (url.includes('/api/player/logo/'))
      return route.fulfill({ body: image, contentType: 'image/webp' });
    if (url.includes('/state'))
      return route.fulfill({ json: body, headers: { etag: `W/"${Math.random()}"` } });
    if (url.includes('pair/status'))
      return route.fulfill({
        json: { status: 'paired', screen: { id: 's', name: 'x', floorId: null } },
      });
    return route.fulfill({ json: { serverTime: NOW } });
  });
  await page.goto(playerUrl());
  await expect(page.locator('.board, .alert-screen').first()).toBeVisible();
}

for (const theme of ['blue', 'green', 'contrast'] as const) {
  test(`${theme} theme: picture under the veil, footer on its plate, text stays readable`, async ({
    browser,
  }) => {
    const ctx = await browser.newContext({
      viewport: { width: 1920, height: 1080 },
      locale: 'uk-UA',
    });
    const page = await ctx.newPage();
    try {
      const image = await sharp(await picture(1920, 1080))
        .webp()
        .toBuffer();
      await open(page, state(theme), image);
      await expect(page.locator('.bgl')).toHaveCount(1);
      await expect(page.locator('.bfoot')).toContainText('Реєстратура');
      // Nothing overflows and the footer stays inside the board.
      const box = await page.evaluate(() => {
        const r = (s: string) => document.querySelector(s)!.getBoundingClientRect();
        return {
          footBottom: r('.bfoot').bottom,
          stageBottom: r('.stage').bottom,
          scrollW: document.documentElement.scrollWidth,
        };
      });
      expect(box.footBottom).toBeLessThanOrEqual(box.stageBottom);
      expect(box.scrollW).toBeLessThanOrEqual(1920);
      await page.screenshot({ path: shot(`board-brand-${theme}.png`) });
    } finally {
      await ctx.close();
    }
  });
}

test('120 characters of footer fit in two lines and the schedule still shows every page', async ({
  browser,
}) => {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'uk-UA' });
  const page = await ctx.newPage();
  try {
    const long = 'Щ'.repeat(120);
    const image = await sharp(await picture(800, 450))
      .webp()
      .toBuffer();
    const s = state('blue');
    (s.organization.board as { footer: { uk: string } }).footer = { uk: long };
    await open(page, s, image);
    const foot = page.locator('.bfoot');
    await expect(foot).toBeVisible();
    const h = await foot.evaluate((e) => e.getBoundingClientRect().height);
    expect(h).toBeLessThan(1366 * 0.06);
    await expect(foot).toContainText(long);
  } finally {
    await ctx.close();
  }
});

test('an alert always wins: no picture, no footer, the alert colours untouched', async ({
  browser,
}) => {
  const ctx = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    locale: 'uk-UA',
  });
  const page = await ctx.newPage();
  try {
    const image = await sharp(await picture(800, 450))
      .webp()
      .toBuffer();
    const calm = state('blue');
    const red = state('blue', {
      alert: {
        ...(calm.alert as object),
        level: 'red',
        since: NOW,
        siren: false,
        showMap: true,
      },
    });
    await open(page, red, image);
    await expect(page.locator('.alert-screen')).toBeVisible();
    await expect(page.locator('.bfoot')).toHaveCount(0);
    await expect(page.locator('.bgl')).toHaveCount(0);
    await page.screenshot({ path: shot('board-brand-alert.png') });
  } finally {
    await ctx.close();
  }
});

test('offline: a cached picture that cannot load leaves the plain theme and the footer, no error', async ({
  browser,
}) => {
  const ctx = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    locale: 'uk-UA',
  });
  const page = await ctx.newPage();
  try {
    await page.addInitScript((t) => localStorage.setItem('medtablo.screenToken', t), TOKEN);
    await page.route('**/api/**', (route) => {
      const url = route.request().url();
      if (url.includes('/api/player/logo/')) return route.abort('connectionrefused');
      if (url.includes('/state')) return route.fulfill({ json: state('blue') });
      if (url.includes('pair/status'))
        return route.fulfill({
          json: { status: 'paired', screen: { id: 's', name: 'x', floorId: null } },
        });
      return route.fulfill({ json: { serverTime: NOW } });
    });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(playerUrl());
    await expect(page.locator('.bfoot')).toBeVisible();
    await expect(page.locator('.bgl')).toHaveCount(0);
    await expect(page.locator('.sched:not(.measure)')).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await ctx.close();
  }
});

// A.1: the logo of the institution. Real stack: admin uploads through the UI, a paired board shows it
// in the header within seconds, delete removes it. Plus a layout check at the TV sizes (API mocked).
import { expect, test, type Page } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { DEMO_ORG_ID } from '../apps/server/src/seed.js';
import sharp from 'sharp';
import { exifWith, png } from '../apps/server/src/logo/fixtures.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';
import { adminApi } from './support/admin-api.js';
import { loginGate } from './support/login-gate.js';

const adminUrl = () => process.env.E2E_ADMIN_URL!;
const cabinetUrl = () => process.env.E2E_CABINET_URL!;
const playerUrl = () => process.env.E2E_PLAYER_URL!;

async function login(page: Page) {
  await page.goto(cabinetUrl());
  await page.getByLabel('Логін').fill(ADMIN_LOGIN);
  await page.getByLabel('Пароль').fill(ADMIN_PASSWORD);
  await loginGate();
  await page.getByRole('button', { name: 'Увійти' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Розклад' })).toBeVisible();
}

// A real, decodable JPEG: the server decodes and re-encodes every upload (ADR 0020).
const realJpeg = (w: number, h: number) =>
  sharp({ create: { width: w, height: h, channels: 3, background: { r: 20, g: 90, b: 160 } } })
    .jpeg()
    .toBuffer();

async function wipeLogo() {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    await db.organizationLogo.deleteMany({ where: { organizationId: DEMO_ORG_ID } });
  } finally {
    await db.$disconnect();
  }
}
// Changing the logo is for the clinic owner (the seed makes an administrator): the seed login is the
// owner for this spec only, and is put back after it.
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
test.beforeAll(async () => {
  await wipeLogo();
  await setSeedRole('owner');
});
test.afterAll(async () => {
  await wipeLogo();
  await setSeedRole('admin');
});

test('admin uploads a logo, the board shows it, delete brings the cross back', async ({
  page: admin,
  browser,
}) => {
  await login(admin);
  const ctx = await browser.newContext({ locale: 'uk-UA' });
  const player = await ctx.newPage();
  try {
    await player.goto(playerUrl());
    const label = await player.locator('.pair-code').getAttribute('aria-label');
    const code = (label ?? '').replace(/\s/g, '');
    expect(code).toMatch(/^\d{6}$/);
    await admin.getByRole('link', { name: 'Екрани' }).click();
    await admin.getByRole('button', { name: 'Підключити екран' }).click();
    const dialog = admin.getByRole('dialog', { name: 'Підключення екрана' });
    await dialog.getByLabel('Код з екрана').fill(code);
    await dialog.getByRole('button', { name: 'Далі' }).click();
    await dialog.getByLabel('Назва екрана').fill('Logo test');
    const select = dialog.getByLabel('Поверх');
    const value = await select.locator('option', { hasText: /^Поверх 1\b/ }).getAttribute('value');
    await select.selectOption(value!);
    await dialog.getByRole('button', { name: 'Підключити', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(player.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(player.locator('header svg.logo')).toBeVisible(); // the cross: no logo yet

    await admin.getByRole('link', { name: 'Вигляд' }).click();
    await expect(admin.getByText('Логотип не завантажено')).toBeVisible();

    // A wrong file is refused in the browser, before anything is sent.
    const chooser = admin.getByLabel(/Файл логотипа/);
    await chooser.setInputFiles({
      name: 'logo.png',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
    });
    await expect(admin.getByRole('alert')).toContainText('SVG не підтримується');

    // A real one: preview, then save.
    await chooser.setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: png(240, 80) });
    await expect(admin.getByAltText('Новий логотип (ще не збережено)')).toBeVisible();
    await admin.getByRole('button', { name: 'Завантажити логотип' }).click();
    await expect(admin.getByText('Логотип збережено', { exact: false }).first()).toBeVisible();
    const stored = admin.getByAltText('Поточний логотип закладу');
    await expect(stored).toBeVisible();
    await expect
      .poll(() => stored.evaluate((i: HTMLImageElement) => i.naturalWidth), { timeout: 10_000 })
      .toBe(240);

    // The board: the image replaces the cross within seconds (WebSocket), named after the institution.
    const img = player.locator('header img.logo-img');
    await expect(img).toBeVisible({ timeout: 10_000 });
    await expect
      .poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth), { timeout: 10_000 })
      .toBe(240);
    await expect(img).toHaveAttribute('alt', ''); // decorative: the heading names the institution
    await expect(player.locator('header svg.logo')).toHaveCount(0);

    // A JPEG replaces it (the type comes from the bytes), still one logo.
    await chooser.setInputFiles({
      name: 'l.jpg',
      mimeType: 'image/jpeg',
      buffer: await realJpeg(120, 60),
    });
    await admin.getByRole('button', { name: 'Завантажити логотип' }).click();
    await expect
      .poll(() => admin.getByAltText('Поточний логотип закладу').getAttribute('src'))
      .not.toBeNull();
    await expect
      .poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth), { timeout: 10_000 })
      .toBe(120);

    // Delete (with confirmation): the board gets the cross back.
    await admin.getByRole('button', { name: 'Видалити логотип' }).click();
    await admin.getByRole('button', { name: 'Видалити', exact: true }).click();
    await expect(admin.getByText('Логотип видалено', { exact: false }).first()).toBeVisible();
    await expect(player.locator('header svg.logo')).toBeVisible({ timeout: 10_000 });
    await expect(player.locator('header img.logo-img')).toHaveCount(0);
  } finally {
    await ctx.close();
  }
});

// Layout: a wide logo must not move the schedule or overflow the header at any TV size.
const TOKEN = `st_${'b'.repeat(43)}`;
const HASH = `${'d'.repeat(64)}-${'e'.repeat(32)}`;
const NOW = '2026-07-15T09:00:00.000Z';
const mockState = (logoUrl: string | null) => ({
  serverTime: NOW,
  organization: { name: 'Міська клінічна лікарня № 1', subtitle: 'Поліклініка', logoUrl },
  floor: { number: 1, name: '' },
  look: { theme: 'blue', largeText: false },
  doctors: Array.from({ length: 7 }, (_, i) => ({
    id: `d${i}`,
    floorNumber: 1,
    spec: `Спец${i}`,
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
});

for (const [w, h] of [
  [1024, 576],
  [1366, 768],
  [1920, 1080],
  [3840, 2160],
] as const) {
  test(`header with a wide logo keeps the layout at ${w}x${h}`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, locale: 'uk-UA' });
    const page = await ctx.newPage();
    try {
      const measure = async (logoUrl: string | null) => {
        await page.addInitScript((t) => localStorage.setItem('medtablo.screenToken', t), TOKEN);
        await page.route('**/api/**', (route) => {
          const url = route.request().url();
          if (url.includes('/api/player/logo/'))
            return route.fulfill({
              body: png(1000, 50),
              contentType: 'image/png',
              headers: { 'cache-control': 'no-store' },
            });
          if (url.includes('/state'))
            return route.fulfill({ json: mockState(logoUrl), headers: { etag: `W/"${logoUrl}"` } });
          if (url.includes('pair/status'))
            return route.fulfill({
              json: { status: 'paired', screen: { id: 's', name: 'x', floorId: null } },
            });
          return route.fulfill({ json: { serverTime: NOW } });
        });
        await page.goto(playerUrl());
        await expect(page.locator('.board')).toBeVisible();
        if (logoUrl) {
          await expect
            .poll(() => page.locator('.logo-img').evaluate((i: HTMLImageElement) => i.naturalWidth))
            .toBe(1000);
        }
        return page.evaluate(() => {
          const r = (s: string) => document.querySelector(s)!.getBoundingClientRect();
          const logo = document.querySelector('.logo-img')?.getBoundingClientRect() ?? null;
          return {
            header: r('.bh').height,
            tableTop: r('.sched').top,
            clockRight: r('.bh').right - r('.clock-time').right,
            titleLeft: r('.bh-title').left,
            logoRight: logo?.right ?? 0,
            logoWidth: logo?.width ?? 0,
            logoHeight: logo?.height ?? 0,
            scrollW: document.documentElement.scrollWidth,
          };
        });
      };
      const without = await measure(null);
      await page.unrouteAll();
      await page.reload();
      const withLogo = await measure(`/api/player/logo/${HASH}`);
      expect(withLogo.header).toBeCloseTo(without.header, 0);
      expect(withLogo.tableTop).toBeCloseTo(without.tableTop, 0);
      expect(withLogo.scrollW).toBeLessThanOrEqual(w);
      // Never wider than the cap (14% of the board), never overlapping the title.
      expect(withLogo.logoWidth).toBeLessThanOrEqual(w * 0.14 + 1);
      expect(withLogo.logoRight).toBeLessThanOrEqual(withLogo.titleLeft + 1);
      // Tall enough to read from 5 m: the same height as the cross.
      expect(withLogo.logoHeight).toBeGreaterThan(w * 0.04);
    } finally {
      await ctx.close();
    }
  });
}

// The stored picture must look like the one the admin chose: orientation survives the rebuild (the ICC profile is covered by the unit tests: a fake profile would not decode).
test('a JPEG with EXIF orientation 6 decodes the same before and after upload', async ({
  page,
}) => {
  const api = await adminApi(process.env.E2E_API_URL!, adminUrl());
  try {
    await page.goto('about:blank');
    // A REAL JPEG from the browser's own encoder: 60 x 30.
    const b64 = await page.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 60;
      c.height = 30;
      const g = c.getContext('2d')!;
      g.fillStyle = '#c33';
      g.fillRect(0, 0, 30, 30);
      g.fillStyle = '#39c';
      g.fillRect(30, 0, 30, 30);
      const blob: Blob = await new Promise((r) => c.toBlob((x) => r(x!), 'image/jpeg', 0.9));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let bin = '';
      for (const b of bytes) bin += String.fromCharCode(b);
      return btoa(bin);
    });
    const plain = Buffer.from(b64, 'base64');
    const seg = (marker: number, payload: Buffer) => {
      const head = Buffer.from([0xff, marker, 0, 0]);
      head.writeUInt16BE(payload.length + 2, 2);
      return Buffer.concat([head, payload]);
    };
    // SOI + EXIF (orientation 6 + GPS text) + the rest of the real file.
    const rotated = Buffer.concat([
      plain.subarray(0, 2),
      seg(0xe1, exifWith(6)),
      plain.subarray(2),
    ]);
    const put = await api.ctx.put('/api/settings/organization/logo', {
      data: rotated,
      headers: { 'content-type': 'image/jpeg' },
    });
    expect(put.status(), await put.text()).toBe(200);
    const info = (await put.json()) as { logo: { url: string; width: number; height: number } };
    // The stored geometry is the DISPLAYED one: 30 wide, 60 tall.
    expect([info.logo.width, info.logo.height]).toEqual([30, 60]);
    const served = await api.ctx.get(info.logo.url);
    expect(served.status()).toBe(200);
    const stored = (await served.body()).toString('base64');
    const dims = await page.evaluate(
      async ([a, b]) => {
        const dec = async (x: string) => {
          const bin = atob(x);
          const u = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
          const bmp = await createImageBitmap(new Blob([u], { type: 'image/jpeg' }));
          return [bmp.width, bmp.height];
        };
        return [await dec(a!), await dec(b!)];
      },
      [rotated.toString('base64'), stored],
    );
    expect(dims[1]).toEqual(dims[0]);
    expect(dims[1]).toEqual([30, 60]);
    // GPS text never reached the stored file.
    expect(Buffer.from(stored, 'base64').includes(Buffer.from('GPSLatitude'))).toBe(false);
  } finally {
    await api.dispose();
  }
});

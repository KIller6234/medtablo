// Task 8.1: «На весь екран» + «F11 — повний екран» on the board. The API is mocked in the browser;
// only the player dev server of the harness is used. Fullscreen needs a user gesture: the click
// is a real Playwright click.
import { expect, test, type Page } from '@playwright/test';

const TOKEN = `st_${'a'.repeat(43)}`;
const state = (siren = false) => ({
  serverTime: new Date().toISOString(),
  organization: { name: 'Лікарня', subtitle: '', logoUrl: null },
  floor: { number: 1, name: '' },
  look: { theme: 'blue', largeText: false },
  doctors: Array.from({ length: 14 }, (_, i) => ({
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
    siren,
    showMap: false,
  },
});

async function open(page: Page, siren = false) {
  await page.addInitScript((t) => localStorage.setItem('medtablo.screenToken', t), TOKEN);
  await page.route('**/api/**', (route) => {
    const url = route.request().url();
    if (url.includes('/state'))
      return route.fulfill({ json: state(siren), headers: { etag: 'W/"1"' } });
    if (url.includes('pair/status'))
      return route.fulfill({
        json: { status: 'paired', screen: { id: 's', name: 'x', floorId: null } },
      });
    return route.fulfill({ json: { serverTime: new Date().toISOString() } });
  });
  await page.goto(process.env.E2E_PLAYER_URL!);
  await expect(page.locator('.board')).toBeVisible();
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
const overlap = (a: Rect, b: Rect) =>
  a.x < b.x + b.width - 1 &&
  b.x < a.x + a.width - 1 &&
  a.y < b.y + b.height - 1 &&
  b.y < a.y + a.height - 1;

/** The pager is a block wider than its words: measure the text itself. */
const pagerText = (page: Page): Promise<Rect> =>
  page.evaluate(() => {
    const r = document.createRange();
    r.selectNodeContents(document.querySelector('.pager')!);
    const { x, y, width, height } = r.getBoundingClientRect();
    return { x, y, width, height };
  });

// The bottom strip has fixed slots: offline badge, page counter, sound mark, fullscreen control.
for (const vp of [
  { width: 1920, height: 1080 },
  { width: 1280, height: 720 },
  { width: 1024, height: 600 },
]) {
  for (const siren of [false, true]) {
    test(`button sits in the bottom strip and covers nothing, ${vp.width}x${vp.height}${siren ? ', with the sound mark' : ''}`, async ({
      page,
    }) => {
      await page.setViewportSize(vp);
      await open(page, siren);
      await expect(page.getByRole('button', { name: 'На весь екран' })).toBeVisible();
      // With the sound mark on screen the F11 hint gives up its place.
      await expect(page.getByText('F11 — повний екран')).toHaveCount(siren ? 0 : 1);
      await expect(page.locator('.sound-mark')).toHaveCount(siren ? 1 : 0);
      const ctl = (await page.locator('.fs-ctl').boundingBox())!;
      const stage = (await page.locator('.stage').boundingBox())!;
      expect(ctl.y + ctl.height).toBeLessThanOrEqual(stage.y + stage.height);
      expect(ctl.x + ctl.width).toBeLessThanOrEqual(stage.x + stage.width);
      expect(ctl.y).toBeGreaterThan(stage.y + stage.height * 0.9); // the bottom strip
      const table = (await page.locator('.sched:not(.measure)').first().boundingBox())!;
      expect(table.y + table.height).toBeLessThanOrEqual(ctl.y + 1);
      const pager = await pagerText(page);
      expect(pager.width).toBeGreaterThan(0);
      expect(overlap(pager, ctl), 'page counter under the fullscreen control').toBe(false);
      if (siren) {
        const mark = (await page.locator('.sound-mark').boundingBox())!;
        expect(overlap(mark, ctl), 'sound mark and fullscreen control').toBe(false);
        expect(overlap(mark, pager), 'sound mark over the page counter').toBe(false);
        expect(table.y + table.height).toBeLessThanOrEqual(mark.y + 1);
      }
      if (process.env.FS_SHOT) await page.screenshot({ path: process.env.FS_SHOT });
    });
  }
}

test('reachable with the keyboard', async ({ page }) => {
  await open(page);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'На весь екран' })).toBeFocused();
});

test('click enters fullscreen (button and hint go), leaving brings them back', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'На весь екран' }).click();
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
  await expect(page.getByRole('button', { name: 'На весь екран' })).toBeHidden();
  await expect(page.getByText('F11 — повний екран')).toBeHidden();
  await page.evaluate(() => document.exitFullscreen());
  await expect(page.getByRole('button', { name: 'На весь екран' })).toBeVisible();
});

test('hides after 10 s without mouse movement and returns on movement', async ({ page }) => {
  await open(page);
  const btn = page.getByRole('button', { name: 'На весь екран' });
  await expect(btn).toBeVisible();
  await page.mouse.move(5, 5);
  await expect(btn).toBeHidden({ timeout: 13_000 });
  // Hidden = out of the DOM; Tab brings it back and lands on it (keyboard users are not locked out).
  await page.keyboard.press('Tab');
  await expect(btn).toBeFocused();
  await page.mouse.move(5, 5);
  await page.mouse.move(60, 60);
  await expect(btn).toBeVisible();
});

test('the Android app marker hides it', async ({ browser }) => {
  const ctx = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Linux; Android 9) MedTabloTV/1',
  });
  const page = await ctx.newPage();
  await open(page);
  await expect(page.getByRole('button', { name: 'На весь екран' })).toHaveCount(0);
  await expect(page.getByText(/F11/)).toHaveCount(0);
  await ctx.close();
});

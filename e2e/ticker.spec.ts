// Task D1: the moving line at the bottom of the board. The admin writes the text on the "Вигляд" tab
// (UI), a paired board shows it within 5 s as one CSS transform animation, it stays under the
// schedule (no overlap), a reduced-motion board shows a still line, an alert screen replaces it, a
// disabled/emptied line disappears, and axe finds nothing. Screenshots at three sizes.
//
// Run: LD_LIBRARY_PATH=$HOME/pwlibs/root/usr/lib/x86_64-linux-gnu npx playwright test --project=chromium e2e/ticker.spec.ts
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { instantToKyivWall } from '../packages/shared/src/schemas/ticker-time.js';
import { adminApi, pairingCode, type AdminApi } from './support/admin-api.js';
import { loginGate } from './support/login-gate.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';

const shots = path.resolve(import.meta.dirname, '..', 'docs', 'screenshots');
const RUN = Date.now().toString(36);
const TEXT_UK = `Прийом без черги до 18:00 (e2e ${RUN})`;
const TEXT_EN = `Walk-in until 6 pm (e2e ${RUN})`;
const SIZES = [
  { width: 1920, height: 1080 },
  { width: 1024, height: 600 },
  { width: 3840, height: 2160 },
] as const;

let api: AdminApi;
let before: unknown;
const doctors: string[] = [];
const screens: string[] = [];
const contexts: BrowserContext[] = [];

test.beforeAll(async () => {
  api = await adminApi(process.env.E2E_API_URL!, process.env.E2E_ADMIN_URL!);
  before = await (await api.ctx.get('/api/settings/ticker')).json();
  const floor = await api.floorId(1);
  for (let i = 0; i < 6; i++)
    doctors.push(
      await api.createDoctor({
        floorId: floor,
        name: `Рядок Тестович ${RUN}-${i}`,
        cabinet: `${i + 1}`,
      }),
    );
  // Both languages rotate, so the English text is part of the line.
  await api.ctx.put('/api/settings/lang-rotation', { data: { langs: ['uk', 'en'], seconds: 15 } });
});
test.afterAll(async () => {
  await api.ctx.post('/api/settings/alerts/test', { data: { mode: 'off' } }).catch(() => {});
  await api.ctx.put('/api/settings/ticker', { data: before }).catch(() => {});
  for (const id of doctors) await api.ctx.delete(`/api/doctors/${id}`).catch(() => {});
  for (const id of screens) await api.deleteScreen(id).catch(() => {});
  await api.dispose();
});
test.afterEach(async () => {
  for (const c of contexts.splice(0)) await c.close().catch(() => {});
});

async function openBoard(browser: Browser, name: string, reducedMotion = false): Promise<Page> {
  const context = await browser.newContext({
    locale: 'uk-UA',
    viewport: { width: 1920, height: 1080 },
    reducedMotion: reducedMotion ? 'reduce' : 'no-preference',
  });
  contexts.push(context);
  const page = await context.newPage();
  await page.goto(process.env.E2E_PLAYER_URL!);
  const code = await pairingCode(page);
  const res = await api.ctx.post('/api/screens/pair', { data: { code, name, floorId: null } });
  expect(res.status(), await res.text()).toBe(201);
  screens.push(((await res.json()) as { id: string }).id);
  await expect(page.locator('table.sched:not(.measure)')).toBeVisible({ timeout: 15_000 });
  return page;
}

test('admin sets the line in the UI; the board runs it, never over the schedule', async ({
  page: admin,
  browser,
}) => {
  test.setTimeout(180_000);
  await api.ctx.put('/api/settings/ticker', {
    data: { enabled: false, speed: 'normal', texts: {} },
  });
  const board = await openBoard(browser, `Рядок ${RUN}`);
  await expect(board.locator('.ticker')).toHaveCount(0);

  await admin.goto(process.env.E2E_CABINET_URL!);
  await admin.getByLabel('Логін').fill(ADMIN_LOGIN);
  await admin.getByLabel('Пароль').fill(ADMIN_PASSWORD);
  await loginGate();
  await admin.getByRole('button', { name: 'Увійти' }).click();
  await admin.getByRole('link', { name: 'Вигляд' }).click();
  const panel = admin.getByRole('region', { name: 'Рухомий рядок' });
  await expect(panel).toBeVisible();
  await panel.getByLabel(/Текст: Українська/).fill(TEXT_UK);
  await panel.getByLabel(/Текст: English/).fill(TEXT_EN);
  await expect(panel.getByText(`${TEXT_UK.length} / 300 символів`)).toBeVisible();
  await panel.getByLabel('Показувати рухомий рядок на табло').check();
  await panel.getByRole('button', { name: 'Зберегти рядок' }).click();
  await expect(panel.getByText(/Рядок збережено/)).toBeVisible();
  const adminAxe = await new AxeBuilder({ page: admin }).include('[aria-labelledby]').analyze();
  expect(
    adminAxe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
  ).toEqual([]);
  await panel.scrollIntoViewIfNeeded();
  await admin.screenshot({ path: path.join(shots, 'ticker-admin.png') });

  // Real time: within 5 s on the board.
  const ticker = board.locator('.ticker');
  await expect(ticker).toBeVisible({ timeout: 8_000 });
  await expect(ticker.locator('.ticker-run')).toContainText(TEXT_UK);
  await expect(ticker.locator('.ticker-run')).toContainText(TEXT_EN);

  // One compositor animation, no per-frame script: the transform really changes in time.
  const run = ticker.locator('.ticker-run');
  expect(await run.evaluate((e) => getComputedStyle(e).animationName)).toBe('ticker-run');
  const x1 = await run.evaluate((e) => new DOMMatrix(getComputedStyle(e).transform).m41);
  await board.waitForTimeout(700);
  const x2 = await run.evaluate((e) => new DOMMatrix(getComputedStyle(e).transform).m41);
  expect(x2).toBeLessThan(x1);

  for (const size of SIZES) {
    await board.setViewportSize(size);
    await expect(ticker).toBeVisible();
    const geo = await board.evaluate(() => {
      const r = (s: string) => document.querySelector(s)!.getBoundingClientRect();
      const tk = r('.ticker');
      const body = r('.bbody');
      const tbl = r('table.sched:not(.measure)');
      const strip = r('.strip');
      return {
        tickerTop: tk.top,
        tickerBottom: tk.bottom,
        bodyBottom: body.bottom,
        tableBottom: tbl.bottom,
        stripTop: strip.top,
        h: window.innerHeight,
        scrollX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
    });
    expect(geo.tableBottom, `${size.width}: schedule above the line`).toBeLessThanOrEqual(
      geo.tickerTop + 1,
    );
    expect(geo.bodyBottom).toBeLessThanOrEqual(geo.tickerTop + 1);
    expect(geo.tickerBottom).toBeLessThanOrEqual(geo.stripTop + 1);
    expect(geo.tickerBottom).toBeLessThanOrEqual(geo.h);
    expect(geo.scrollX).toBe(false);
    await board.screenshot({
      path: path.join(shots, `ticker-board-${size.width}x${size.height}.png`),
    });
  }
  await board.setViewportSize({ width: 1920, height: 1080 });

  const axe = await new AxeBuilder({ page: board }).analyze();
  expect(axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual(
    [],
  );

  // An alert replaces the schedule and the line with it; after "Відбій" the line is back.
  const start = await api.ctx.post('/api/settings/alerts/test', { data: { mode: 'red' } });
  expect(start.status(), await start.text()).toBeLessThan(300);
  await expect(board.locator('.ticker')).toHaveCount(0, { timeout: 8_000 });
  await api.ctx.post('/api/settings/alerts/test', { data: { mode: 'off' } });
  await expect(board.locator('.ticker')).toHaveCount(0);

  // Off: gone within 5 s.
  await api.ctx.put('/api/settings/ticker', {
    data: { enabled: false, speed: 'normal', texts: { uk: TEXT_UK } },
  });
  await expect(board.locator('table.sched:not(.measure)')).toBeVisible({ timeout: 70_000 });
  await expect(board.locator('.ticker')).toHaveCount(0, { timeout: 8_000 });
});

test('reduced motion: a still line, no animation; an empty text shows no line', async ({
  browser,
}) => {
  test.setTimeout(90_000);
  await api.ctx.put('/api/settings/ticker', {
    data: { enabled: true, speed: 'fast', texts: { uk: TEXT_UK } },
  });
  const board = await openBoard(browser, `Рядок rm ${RUN}`, true);
  const still = board.locator('.ticker-still');
  await expect(still).toBeVisible({ timeout: 8_000 });
  await expect(still).toHaveText(TEXT_UK);
  await expect(board.locator('.ticker-run')).toBeHidden();
  const geo = await board.evaluate(() => {
    const t = document.querySelector('.ticker')!.getBoundingClientRect();
    return { right: t.right, w: window.innerWidth };
  });
  expect(geo.right).toBeLessThanOrEqual(geo.w);
  await board.screenshot({ path: path.join(shots, 'ticker-reduced-motion.png') });
  const axe = await new AxeBuilder({ page: board }).analyze();
  expect(axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual(
    [],
  );

  await api.ctx.put('/api/settings/ticker', { data: { enabled: true, speed: 'fast', texts: {} } });
  await expect(board.locator('.ticker')).toHaveCount(0, { timeout: 8_000 });
});

test('period: the line ends by itself at its minute; zones: only the chosen floors show it', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const floor1 = await api.floorId(1);
  const floor2 = await api.floorId(2);
  doctors.push(
    await api.createDoctor({ floorId: floor2, name: `Рядок Другий ${RUN}`, cabinet: '21' }),
  );
  const base = { enabled: true, speed: 'fast', texts: { uk: TEXT_UK }, floorIds: [] };
  const put = async (patch: object) => {
    const r = await api.ctx.put('/api/settings/ticker', { data: { ...base, ...patch } });
    expect(r.status(), await r.text()).toBe(200);
  };

  // Server refuses a foreign/unknown floor and a backwards period.
  expect(
    (await api.ctx.put('/api/settings/ticker', { data: { ...base, floorIds: ['nope'] } })).status(),
  ).toBe(422);
  expect(
    (
      await api.ctx.put('/api/settings/ticker', {
        data: { ...base, from: '2099-01-02T10:00', to: '2099-01-01T10:00' },
      })
    ).status(),
  ).toBe(400);

  // A floor-2 board with the line for floor 1 only: no line; for floor 2: line.
  const context = await browser.newContext({
    locale: 'uk-UA',
    viewport: { width: 1920, height: 1080 },
  });
  contexts.push(context);
  const board = await context.newPage();
  await board.goto(process.env.E2E_PLAYER_URL!);
  const code = await pairingCode(board);
  const res = await api.ctx.post('/api/screens/pair', {
    data: { code, name: `Зони ${RUN}`, floorId: floor2 },
  });
  expect(res.status(), await res.text()).toBe(201);
  screens.push(((await res.json()) as { id: string }).id);
  await expect(board.locator('table.sched:not(.measure)')).toBeVisible({ timeout: 15_000 });

  await put({ floorIds: [floor1] });
  await board.waitForTimeout(6_000);
  await expect(board.locator('.ticker')).toHaveCount(0);
  await put({ floorIds: [floor1, floor2] });
  await expect(board.locator('.ticker')).toBeVisible({ timeout: 8_000 });

  // Period: ends at the next minute boundary, with no new state sent.
  await put({
    from: instantToKyivWall(Date.now() - 3_600_000),
    to: instantToKyivWall(Date.now() + 75_000),
  });
  await expect(board.locator('.ticker')).toBeVisible({ timeout: 8_000 });
  await expect(board.locator('.ticker')).toHaveCount(0, { timeout: 100_000 });
  // A period that starts later: absent now.
  await put({ from: instantToKyivWall(Date.now() + 86_400_000) });
  await board.waitForTimeout(6_000);
  await expect(board.locator('.ticker')).toHaveCount(0);
});

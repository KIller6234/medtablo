// Task 7.2 (player): the server polls the dev mock `/api/dev/queue-mock` (QUEUE_ALLOW_LOCAL=true in
// the e2e stack, set by support/stack.ts), and the board of a floor shows «Запрошуємо: талон →
// кабінет» in the strip and a badge on the row of that cabinet, within interval + 5 s. A board of
// ANOTHER floor shows neither the strip entry nor the badge of a foreign cabinet. The mock is
// pinned with `?tick=0` (calls A100 -> "1", A101 -> "2", A102 -> "3"), so the test does not depend
// on the clock. Settings are set over the admin API and restored after.
//
// Run: LD_LIBRARY_PATH=$HOME/pwlibs/root/usr/lib/x86_64-linux-gnu npx playwright test --project=chromium e2e/queue-board.spec.ts
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { adminApi, pairingCode, type AdminApi } from './support/admin-api.js';

const apiUrl = () => process.env.E2E_API_URL!;
const adminUrl = () => process.env.E2E_ADMIN_URL!;
const playerUrl = () => process.env.E2E_PLAYER_URL!;

const INTERVAL_SEC = 5;
/** The visible table only: the hidden measuring copy carries the same badges. */
const LIVE_BADGE = 'table.sched:not(.measure) .qbadge';
const DOC_1 = 'Перший Поверхович';
const DOC_2 = 'Другий Поверхович';

let api: AdminApi;
let floor1: string;
let floor2: string;
let before: Record<string, unknown> = {};
const screens: string[] = [];
const contexts: BrowserContext[] = [];

test.beforeAll(async () => {
  api = await adminApi(apiUrl(), adminUrl());
  floor1 = await api.floorId(1);
  floor2 = await api.floorId(2);
  before = (await (await api.ctx.get('/api/settings/queue')).json()) as Record<string, unknown>;
  await api.clearDoctors();
  // Cabinet "1" is called as "1"; the doctor of floor 2 sits in "Каб. 2" (the mock sends "2").
  await api.createDoctor({ floorId: floor1, name: DOC_1, cabinet: '1' });
  await api.createDoctor({ floorId: floor2, name: DOC_2, cabinet: 'Каб. 2' });
});

test.afterAll(async () => {
  await api.ctx
    .put('/api/settings/queue', {
      data: {
        enabled: false,
        url: String(before.url ?? ''),
        intervalSec: Number(before.intervalSec ?? 10),
        listField: String(before.listField ?? ''),
        ticketField: String(before.ticketField ?? 'ticket'),
        cabinetField: String(before.cabinetField ?? 'cabinet'),
        ...(before.keySet ? {} : { clearKey: true }),
      },
    })
    .catch(() => {});
  for (const id of screens) await api.deleteScreen(id).catch(() => {});
  await api.clearDoctors().catch(() => {});
  await api.dispose();
});

test.afterEach(async () => {
  for (const c of contexts.splice(0)) await c.close().catch(() => {});
});

async function openBoard(browser: Browser, name: string, floorId: string): Promise<Page> {
  const context = await browser.newContext({ locale: 'uk-UA' });
  contexts.push(context);
  const page = await context.newPage();
  await page.goto(playerUrl());
  const code = await pairingCode(page);
  const res = await api.ctx.post('/api/screens/pair', { data: { code, name, floorId } });
  expect(res.status(), await res.text()).toBe(201);
  screens.push(((await res.json()) as { id: string }).id);
  await expect(page.locator('table.sched:not(.measure)')).toBeVisible({ timeout: 15_000 });
  return page;
}

test('the board of a floor shows its calls and the badge; another floor does not', async ({
  browser,
}) => {
  const board1 = await openBoard(browser, 'Черга 1 пов.', floor1);
  const board2 = await openBoard(browser, 'Черга 2 пов.', floor2);
  // Nothing before the queue is on.
  await expect(board1.locator('.qstrip')).toHaveCount(0);

  const res = await api.ctx.put('/api/settings/queue', {
    data: {
      enabled: true,
      url: `${apiUrl()}/api/dev/queue-mock?tick=0`,
      intervalSec: INTERVAL_SEC,
      listField: '',
      ticketField: 'ticket',
      cabinetField: 'cabinet',
      apiKey: 'dev-queue-key',
    },
  });
  expect(res.status(), await res.text()).toBe(200);

  const within = (INTERVAL_SEC + 5) * 1000;
  // Floor 1: ticket A100 -> cabinet 1, in the strip and as a badge on DOC_1's row.
  const strip1 = board1.locator('.qstrip');
  await expect(strip1).toBeVisible({ timeout: within });
  await expect(strip1.getByRole('heading', { name: 'Запрошуємо' })).toBeVisible();
  await expect(strip1.locator('.qchip')).toHaveCount(1);
  await expect(strip1.locator('.qchip').first()).toContainText('A100');
  const row1 = board1.locator('table.sched:not(.measure) tbody tr', { hasText: DOC_1 });
  await expect(row1.locator('.qbadge')).toContainText('A100');

  // Floor 2: ticket A101 -> "2" matches the doctor of "Каб. 2" (normalised), and A100 is not there.
  const strip2 = board2.locator('.qstrip');
  await expect(strip2).toBeVisible({ timeout: within });
  await expect(strip2.locator('.qchip')).toHaveCount(1);
  await expect(strip2).toContainText('A101');
  await expect(strip2).not.toContainText('A100');
  await expect(
    board2.locator('table.sched:not(.measure) tbody tr', { hasText: DOC_2 }).locator('.qbadge'),
  ).toContainText('A101');
  await expect(board2.locator(LIVE_BADGE)).toHaveCount(1);
  await expect(board1.locator(LIVE_BADGE)).toHaveCount(1);
  await expect(board1.locator('.qstrip')).not.toContainText('A101');

  // Switching the queue off removes the block from both boards.
  const off = await api.ctx.put('/api/settings/queue', {
    data: {
      enabled: false,
      url: `${apiUrl()}/api/dev/queue-mock?tick=0`,
      intervalSec: INTERVAL_SEC,
      listField: '',
      ticketField: 'ticket',
      cabinetField: 'cabinet',
    },
  });
  expect(off.status(), await off.text()).toBe(200);
  await expect(board1.locator('.qstrip')).toHaveCount(0, { timeout: within });
  await expect(board2.locator(LIVE_BADGE)).toHaveCount(0);
});

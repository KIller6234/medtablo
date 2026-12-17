// Task 9.2: air-raid alerts across outages, on the PRODUCTION build of the player. The server polls a
// LOCAL fake of Ukraine Alarm (never the real service).
//  (4) an alert starts and/or ends while a board has no network: after the link returns the board
//      shows the current state (no stale and no missed alert; «ВІДБІЙ» only within its 60 s);
//  (5) the API server restarts during an alert: the board must never show the schedule meanwhile,
//      also when the provider refuses the first polls (HTTP 429, seen in production) and when the
//      page is reloaded. Since R2.2 the new process restores the alert from the database at once
//      (level red, map "no data" until a poll answers); when the alert ended during the downtime the
//      first poll ends it with «ВІДБІЙ» for 60 s, then the schedule returns.
//
// Run: LD_LIBRARY_PATH=/home/yusig/pwlibs/root/usr/lib/x86_64-linux-gnu npx playwright test --project=player-prod e2e/alert-outage.prod.spec.ts
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { ALERT_OBLAST_REGION_IDS } from '@medtablo/shared';
import { alertEntry } from '../apps/server/src/alerts/fake-upstream.js';
import { adminApi, pairingCode, type AdminApi } from './support/admin-api.js';
import { startAlertsApi, type AlertsApi } from './support/alerts-api.js';
import { startBoardServer, type BoardServer } from './support/prod-board.js';

const OBLAST = 10; // the demo organization's oblast slot (seed): Kyivska
const DOC = 'Тривожний Тестенко';
const CLEAR_WINDOW_MS = 60_000;

let own: AlertsApi;
let api: AdminApi;
let floorId: string;
let settingsBefore: Record<string, unknown>;
const boards: BoardServer[] = [];
const contexts: BrowserContext[] = [];
const screens: string[] = [];

test.beforeAll(async () => {
  // Faster polls than production (20 s instead of 30 s) to keep the spec short.
  own = await startAlertsApi({
    UKRAINEALARM_POLL_INTERVAL_SEC: '20',
    UKRAINEALARM_MAX_REQ_PER_MIN: '6',
  });
  api = await adminApi(own.url, own.url);
  floorId = await api.floorId(1);
  await api.clearDoctors();
  await api.createDoctor({ floorId, name: DOC, cabinet: '601' });
  settingsBefore = (await (await api.ctx.get('/api/settings/alerts')).json()) as Record<
    string,
    unknown
  >;
  const put = await api.ctx.put('/api/settings/alerts', {
    data: { ...settingsBefore, oblast: OBLAST, regionId: null },
  });
  expect(put.status(), await put.text()).toBe(200);
});
test.afterEach(async () => {
  for (const c of contexts.splice(0)) await c.close().catch(() => {});
  for (const b of boards.splice(0)) await b.close().catch(() => {});
  for (const id of screens.splice(0)) await api.deleteScreen(id).catch(() => {});
});
test.afterAll(async () => {
  await api?.ctx
    .put('/api/settings/alerts', {
      data: {
        ...settingsBefore,
        oblast: settingsBefore.oblast,
        regionId: settingsBefore.regionId ?? null,
      },
    })
    .catch(() => {});
  await api?.clearDoctors().catch(() => {});
  await api?.dispose();
  await own?.stop();
});

const alarm = (p: Page) => p.locator('.alert-screen:not(.alert-clear)');
const allClear = (p: Page) => p.locator('.alert-clear');
const schedule = (p: Page) => p.locator('table.sched:not(.measure)');
const badge = (p: Page) => p.locator('.offline-badge');

const setUpstream = (red: boolean) =>
  void (own.fake.state.alerts = red ? [alertEntry(ALERT_OBLAST_REGION_IDS[OBLAST]!, 'Red')] : []);

/** What the SERVER thinks now (the admin's alert status). */
async function serverAlert(): Promise<{ level: string; hasData: boolean }> {
  const r = await api.ctx.get('/api/settings/alerts/status');
  expect(r.status()).toBe(200);
  return (await r.json()) as { level: string; hasData: boolean };
}
const serverSees = (level: 'red' | 'none') =>
  expect
    .poll(async () => (await serverAlert()).level, {
      timeout: 90_000,
      intervals: [1_000],
      message: `the server sees level ${level}`,
    })
    .toBe(level);

interface Board {
  page: Page;
  /** The network goes: HTTP fails, the open socket is cut. */
  cut(): Promise<void>;
  restore(): Promise<void>;
}

async function openBoard(browser: Browser, name: string, fakeClock = false): Promise<Board> {
  // Its own proxy, so that one board can lose the network while another keeps it.
  const server = await startBoardServer({ apiOrigin: own.url, wsOrigin: own.url });
  boards.push(server);
  const context = await browser.newContext({ locale: 'uk-UA' });
  contexts.push(context);
  const page = await context.newPage();
  if (fakeClock) await page.clock.install({ time: Date.now() });
  await page.goto(server.url + '/');
  const res = await api.ctx.post('/api/screens/pair', {
    data: { code: await pairingCode(page), name, floorId },
  });
  expect(res.status(), await res.text()).toBe(201);
  screens.push(((await res.json()) as { id: string }).id);
  await expect(schedule(page).or(page.locator('.alert-screen'))).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true);
  return {
    page,
    async cut() {
      await context.setOffline(true);
      server.setApi(null);
      server.drop();
    },
    async restore() {
      server.setApi(own.url);
      await context.setOffline(false);
    },
  };
}

/** From now on, counts every moment the page shows no alert screen (the schedule, in effect). */
async function watchForLeaks(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(() => {
    const w = window as unknown as { __leaks: number };
    w.__leaks = 0;
    new MutationObserver(() => {
      if (!document.querySelector('.alert-screen')) w.__leaks++;
    }).observe(document.body, { childList: true, subtree: true });
  });
  return () => page.evaluate(() => (window as unknown as { __leaks: number }).__leaks);
}

test('9.2 (4): an alert starts while the board is offline: shown after the link returns', async ({
  browser,
}) => {
  test.setTimeout(200_000);
  setUpstream(false);
  await serverSees('none');
  const board = await openBoard(browser, 'outage start');
  await expect(alarm(board.page)).toHaveCount(0);

  await board.cut();
  setUpstream(true);
  await serverSees('red');
  await expect(schedule(board.page)).toBeVisible(); // it cannot know yet
  await board.restore();
  await expect(alarm(board.page)).toHaveAttribute('data-alert', 'red', { timeout: 35_000 });
  await expect(badge(board.page)).toHaveText('', { timeout: 35_000 });
});

test('9.2 (4): an alert ends while boards are offline; one that started and ended unseen is not shown late', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  setUpstream(false);
  await serverSees('none');
  // Offline before the alert starts / offline during it / back within the 60 s of «ВІДБІЙ».
  const unseen = await openBoard(browser, 'outage unseen');
  await unseen.cut();
  const during = await openBoard(browser, 'outage during');
  const quick = await openBoard(browser, 'outage quick');
  setUpstream(true);
  await serverSees('red');
  for (const b of [during, quick]) await expect(alarm(b.page)).toBeVisible();
  await during.cut();
  await quick.cut();
  await expect(alarm(during.page)).toBeVisible(); // the last known state stays while offline

  setUpstream(false);
  await serverSees('none');
  const clearedAt = Date.now();
  // Back right after the end: the all-clear screen, then the schedule.
  await quick.restore();
  await expect(allClear(quick.page)).toBeVisible({ timeout: 35_000 });
  await expect(schedule(quick.page)).toBeVisible({ timeout: 75_000 });

  // Back after the all-clear window: straight to the schedule.
  await quick.page.waitForTimeout(Math.max(0, clearedAt + CLEAR_WINDOW_MS + 5_000 - Date.now()));
  for (const b of [during, unseen]) {
    await b.restore();
    await expect(badge(b.page)).toHaveText('', { timeout: 35_000 });
    await expect(schedule(b.page)).toBeVisible({ timeout: 35_000 });
    await expect(b.page.locator('.alert-screen')).toHaveCount(0);
  }
});

test('9.2 (4): offline longer than 30 min during an alert: the old warning goes, the current one returns with the link', async ({
  browser,
}) => {
  test.setTimeout(200_000);
  setUpstream(true);
  await serverSees('red');
  const board = await openBoard(browser, 'outage long', true);
  await expect(alarm(board.page)).toBeVisible();
  await board.cut();
  await board.page.clock.fastForward('10:00');
  await expect(alarm(board.page)).toBeVisible();
  await expect(badge(board.page)).toHaveText(/^Офлайн з \d\d:\d\d$/);
  await board.page.clock.fastForward('21:00');
  await expect(schedule(board.page)).toBeVisible();
  await expect(allClear(board.page)).toHaveCount(0); // never inferred
  await board.restore();
  await expect(alarm(board.page)).toBeVisible({ timeout: 35_000 });
});

test('9.2 (5): the server restarts during an alert: the warning never gives way to the schedule', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  setUpstream(true);
  await serverSees('red');
  const board = await openBoard(browser, 'restart plain');
  const reloaded = await openBoard(browser, 'restart reload');
  for (const b of [board, reloaded]) await expect(alarm(b.page)).toBeVisible();
  const leaks = await watchForLeaks(board.page);

  // The provider refuses the restarted server (HTTP 429): no poll has answered, but the alert comes
  // back from the database (R2.2), unconfirmed, so "no data" on the map.
  await own.stopServer();
  own.fake.state.mode = 'too_many';
  await own.startServer();
  await expect.poll(async () => (await serverAlert()).level).toBe('red');
  expect((await serverAlert()).hasData).toBe(false);
  // The boards have re-read the state from the new process ("no data" on the map is the sign).
  for (const b of [board, reloaded]) {
    await expect(b.page.locator('.alert-screen .amap[data-has-data="false"]')).toBeVisible({
      timeout: 45_000,
    });
    await expect(alarm(b.page)).toHaveAttribute('data-alert', 'red');
  }
  await reloaded.page.reload();
  await expect(alarm(reloaded.page)).toHaveAttribute('data-alert', 'red');
  await reloaded.page.waitForTimeout(3_000);
  await expect(alarm(reloaded.page)).toHaveAttribute('data-alert', 'red');

  // The provider answers again: the server learns of the alert; the boards never left it.
  own.fake.state.mode = 'ok';
  await serverSees('red');
  await expect(board.page.locator('.alert-screen .amap[data-has-data="true"]')).toBeVisible({
    timeout: 70_000,
  });
  expect(await leaks(), 'moments without the warning').toBe(0);

  // A second restart with a healthy provider (the 2-5 s before the first poll), then the real end.
  await own.stopServer();
  await own.startServer();
  await serverSees('red');
  await board.page.waitForTimeout(8_000);
  expect(await leaks(), 'moments without the warning').toBe(0);
  setUpstream(false);
  await serverSees('none');
  await expect(allClear(board.page)).toBeVisible({ timeout: 10_000 });
});

test('9.2 (5): the alert ends while the server is down: the schedule returns after the first good poll', async ({
  browser,
}) => {
  test.setTimeout(200_000);
  setUpstream(true);
  await serverSees('red');
  const board = await openBoard(browser, 'restart ended');
  await expect(alarm(board.page)).toBeVisible();
  await own.stopServer();
  setUpstream(false);
  await own.startServer();
  // R2.2: the restarted server restored the alert, its first poll finds it over: «ВІДБІЙ» for 60 s
  // counted from that poll, then the schedule.
  await expect(allClear(board.page)).toBeVisible({ timeout: 60_000 });
  await expect(schedule(board.page)).toBeVisible({ timeout: 90_000 });
  await expect(board.page.locator('.alert-screen')).toHaveCount(0);
});

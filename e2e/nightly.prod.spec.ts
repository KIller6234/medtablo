// The nightly reload of the production board (5.2b): it fires once in the 03:00-05:00 Kyiv window,
// but never while an alert is on screen; it waits and fires after the alert is gone.
// The API is mocked in the browser (the schedule and the alert are just JSON here), and the page
// clock is set to 02:50 Kyiv so the window is reached by `clock.fastForward`, not by waiting.
//
// Run:  npx playwright test --project=player-prod e2e/nightly.prod.spec.ts
// (with Chromium's libraries on this machine: LD_LIBRARY_PATH=/home/yusig/pwlibs/root/usr/lib/x86_64-linux-gnu)
import { expect, test } from '@playwright/test';
import { startBoardServer, type BoardServer } from './support/prod-board.js';

const TOKEN = `st_${'n'.repeat(43)}`;
const LAST_RELOAD_KEY = 'medtablo.lastNightlyReload';

let board: BoardServer;
test.beforeAll(async () => {
  board = await startBoardServer({ apiOrigin: null, wsOrigin: 'http://unused.invalid' });
});
test.afterAll(async () => board.close());

const alert = (level: 'none' | 'red') => ({
  level,
  since: level === 'none' ? null : new Date().toISOString(),
  source: 'test',
  data: true,
  oblast: 11,
  map: null,
  clearedAt: null,
  siren: false,
});

test('the nightly reload does not fire during an alert and fires once it is over', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const mock = { level: 'red' as 'none' | 'red', etag: 1 };
  // The board takes the night window from the SERVER clock: the mocked server tells the same time
  // as the page clock and moves with it.
  const start = new Date('2026-12-06T00:50:00Z'); // 02:50 Kyiv (EET, UTC+2) on a December night
  let serverMs = start.getTime();
  const forward = async (minutes: number) => {
    serverMs += minutes * 60_000;
    await page.clock.fastForward(minutes * 60_000);
  };
  // A long stretch in 10-minute steps, with a heartbeat answered after each: one jump would skip
  // every confirmation, and the board drops an alert unconfirmed for 30 minutes (ADR 0012 section 5).
  const live = async (minutes: number) => {
    for (let passed = 0; passed < minutes; passed += 10) {
      const beat = page.waitForResponse('**/api/player/heartbeat');
      await forward(10);
      await (await beat).finished();
    }
  };
  const serverTime = () => new Date(serverMs).toISOString();
  await page.addInitScript((t) => localStorage.setItem('medtablo.screenToken', t), TOKEN);
  await page.route('**/api/**', (route) => {
    const url = route.request().url();
    if (url.includes('/state'))
      return route.fulfill({
        json: {
          serverTime: serverTime(),
          organization: { name: 'Лікарня Ніч', subtitle: '', logoUrl: null },
          floor: { number: 1, name: '' },
          look: { theme: 'blue', largeText: false },
          doctors: [
            {
              id: '1',
              floorNumber: 1,
              spec: 'Терапевт',
              name: 'Нічний Н.Н.',
              cabinet: '101',
              hours: ['08:00–14:00', '', '', '', ''],
              note: '',
              isOff: false,
            },
          ],
          languages: [],
          langRotation: { langs: ['uk'], seconds: 15 },
          alert: alert(mock.level),
        },
        headers: { etag: `W/"${mock.etag}"`, 'cache-control': 'no-store' },
      });
    if (url.includes('pair/status'))
      return route.fulfill({
        json: { status: 'paired', screen: { id: 's', name: 'x', floorId: null } },
      });
    return route.fulfill({ json: { serverTime: serverTime() } });
  });
  await page.clock.install({ time: start });

  let navigations = 0;
  await page.goto(board.url + '/');
  page.on('framenavigated', (f) => {
    if (f === page.mainFrame()) navigations++;
  });
  // The alert screen replaces the schedule while it lasts (task 6.x), so wait for either.
  await expect(page.getByText(/ПОВІТРЯНУ ТРИВОГУ|Нічний Н\.Н\./).first()).toBeVisible();

  // Through the whole window (to 05:30 Kyiv) with the alert still on: not one reload.
  await live(160); // the moment itself and the retries (every 10 min inside the night)
  await expect(page.getByText(/ПОВІТРЯНУ ТРИВОГУ/).first()).toBeVisible();
  expect(navigations).toBe(0);
  expect(await page.evaluate((k) => localStorage.getItem(k), LAST_RELOAD_KEY)).toBeNull();

  // The alert ends (the 30 s poll of the socket-less board picks it up), a retry then reloads once.
  // Time is still inside the night for the retry rule (before 07:00 Kyiv).
  mock.level = 'none';
  mock.etag = 2;
  await forward(31 / 60); // the state poll
  await expect.poll(() => page.evaluate(() => document.readyState)).toBe('complete');
  const reloaded = page.waitForEvent('framenavigated', { timeout: 20_000 });
  await forward(10); // the retry timer
  await reloaded;
  await expect(page.getByText('Нічний Н.Н.').first()).toBeVisible();
  expect(await page.evaluate((k) => localStorage.getItem(k), LAST_RELOAD_KEY)).not.toBeNull();
});

test('switched off by the admin (state nightReload: false): no reload all night', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const start = new Date('2026-12-06T00:50:00Z'); // 02:50 Kyiv
  let serverMs = start.getTime();
  const serverTime = () => new Date(serverMs).toISOString();
  await page.addInitScript((t) => localStorage.setItem('medtablo.screenToken', t), TOKEN);
  await page.route('**/api/**', (route) => {
    const url = route.request().url();
    if (url.includes('/state'))
      return route.fulfill({
        json: {
          serverTime: serverTime(),
          organization: { name: 'Лікарня Ніч', subtitle: '', logoUrl: null },
          floor: { number: 1, name: '' },
          look: { theme: 'blue', largeText: false },
          doctors: [],
          languages: [],
          langRotation: { langs: ['uk'], seconds: 15 },
          nightReload: false,
        },
        headers: { etag: 'W/"1"', 'cache-control': 'no-store' },
      });
    if (url.includes('pair/status'))
      return route.fulfill({
        json: { status: 'paired', screen: { id: 's', name: 'x', floorId: null } },
      });
    return route.fulfill({ json: { serverTime: serverTime() } });
  });
  await page.clock.install({ time: start });
  let navigations = 0;
  await page.goto(board.url + '/');
  page.on('framenavigated', (f) => {
    if (f === page.mainFrame()) navigations++;
  });
  await expect(page.getByText('Лікарня Ніч').first()).toBeVisible();
  for (let passed = 0; passed < 180; passed += 10) {
    const beat = page.waitForResponse('**/api/player/heartbeat');
    serverMs += 10 * 60_000;
    await page.clock.fastForward(10 * 60_000);
    await (await beat).finished();
  }
  expect(navigations).toBe(0);
  expect(await page.evaluate((k) => localStorage.getItem(k), LAST_RELOAD_KEY)).toBeNull();
});

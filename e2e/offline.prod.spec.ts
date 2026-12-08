// Task 5.3 (b), plus attempts to break the offline mode of 5.2: the PRODUCTION build of the player
// (service worker + IndexedDB), Chromium's `context.setOffline`, a fake page clock for the 2-minute
// badge threshold.
//
// Run:  npx playwright test --project=player-prod e2e/offline.prod.spec.ts
// (with Chromium's libraries on this machine: LD_LIBRARY_PATH=/home/yusig/pwlibs/root/usr/lib/x86_64-linux-gnu)
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { adminApi, pairingCode, type AdminApi } from './support/admin-api.js';
import { startBoardServer, type BoardServer } from './support/prod-board.js';

const adminUrl = () => process.env.E2E_ADMIN_URL!;
const apiUrl = () => process.env.E2E_API_URL!;
const DOCTOR = 'Офлайн Тестенко';
const KYIV_HHMM = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'Europe/Kyiv',
});
const hhmm = (ms: number) => KYIV_HHMM.format(new Date(ms));
/** Every HH:MM from the minute of `from` to the minute of `to` (both ends, so a minute boundary cannot flake). */
const minutesBetween = (from: number, to: number): string[] => {
  const out: string[] = [];
  for (let m = Math.floor(from / 60_000); m <= Math.floor(to / 60_000); m++)
    out.push(hhmm(m * 60_000));
  return out;
};

let board: BoardServer;
let api: AdminApi;
let floorId: string;
let doctorId: string;

test.beforeAll(async () => {
  board = await startBoardServer({ apiOrigin: apiUrl(), wsOrigin: adminUrl() });
  api = await adminApi(apiUrl(), adminUrl());
  await api.clearDoctors();
  floorId = await api.floorId(1);
});
test.beforeEach(async () => {
  board.setApi(apiUrl());
  board.setSw('sw.js');
  await api.clearDoctors();
  doctorId = await api.createDoctor({ floorId, name: DOCTOR, cabinet: '301' });
});
test.afterAll(async () => {
  await api.clearDoctors().catch(() => {});
  await api.dispose();
  await board.close();
});

const row = (page: Page) =>
  page.locator('table.sched:not(.measure) tbody tr', { hasText: DOCTOR }).locator('td.c-cab');
const badge = (page: Page) => page.locator('.offline-badge');

/** A paired board whose worker controls the page and whose state is saved in IndexedDB. */
async function bootBoard(
  browser: Browser,
  opts: { fakeClock?: boolean } = {},
): Promise<{ context: BrowserContext; page: Page; token: () => Promise<string | null> }> {
  const context = await browser.newContext({ locale: 'uk-UA' });
  const page = await context.newPage();
  if (opts.fakeClock) await page.clock.install({ time: Date.now() });
  await page.goto(board.url + '/');
  await api.pair(await pairingCode(page), 'Prod offline', floorId);
  await expect(row(page)).toHaveText('301');
  await expect(badge(page)).toHaveText('');
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true);
  await expect.poll(() => savedRecord(page)).not.toBeNull();
  return {
    context,
    page,
    token: () => page.evaluate(() => localStorage.getItem('medtablo.screenToken')),
  };
}

/** The saved record of the last state (`savedAt`), or null. Read straight from IndexedDB. */
function savedRecord(page: Page): Promise<{ savedAt: number } | null> {
  return page.evaluate(
    () =>
      new Promise<{ savedAt: number } | null>((resolve) => {
        const open = indexedDB.open('medtablo-player');
        open.onerror = () => resolve(null);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('kv')) return resolve(null);
          const get = db.transaction('kv').objectStore('kv').get('lastState');
          get.onerror = () => resolve(null);
          get.onsuccess = () => {
            db.close();
            resolve(get.result ? { savedAt: (get.result as { savedAt: number }).savedAt } : null);
          };
        };
      }),
  );
}

/** Rewrites `savedAt` of the saved record (ages it without waiting). */
function setSavedAt(page: Page, savedAt: number): Promise<void> {
  return page.evaluate(
    (at) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('medtablo-player');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('kv', 'readwrite');
          const store = tx.objectStore('kv');
          const get = store.get('lastState');
          get.onsuccess = () =>
            void store.put({ ...(get.result as object), savedAt: at }, 'lastState');
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    savedAt,
  );
}

test('5.3b: offline the schedule stays, the badge comes after 2 minutes, a cold start works, and coming back syncs a change made meanwhile', async ({
  browser,
}) => {
  const { context, page } = await bootBoard(browser, { fakeClock: true });
  try {
    const tLoaded = Date.now();

    await context.setOffline(true);
    // A change made while the screen has no network.
    await api.setCabinet(doctorId, '302');
    // The schedule keeps showing; a short outage shows no badge (a blip is not an outage).
    await expect(row(page)).toHaveText('301');
    await expect(badge(page)).toHaveText('');

    // Two minutes without a confirmed read (the page clock jumps; nothing else waits).
    await page.clock.fastForward('02:10');
    await expect(badge(page)).toHaveText(/^Офлайн з \d\d:\d\d$/);
    const tOffline = Date.now();
    const shown = (await badge(page).innerText()).replace('Офлайн з ', '');
    expect(
      minutesBetween(tLoaded - 60_000, tOffline),
      'badge time = last confirmed read',
    ).toContain(shown);
    await expect(row(page)).toHaveText('301');

    // Cold start without the network: shell from the worker, schedule from IndexedDB.
    await page.reload();
    await expect(page.locator('.board')).toBeVisible();
    await expect(row(page)).toHaveText('301');
    await expect(badge(page)).toHaveText(/^Офлайн з \d\d:\d\d$/);
    const cold = (await badge(page).innerText()).replace('Офлайн з ', '');
    expect(
      minutesBetween(tLoaded - 60_000, Date.now()),
      'cached time is not in the future',
    ).toContain(cold);

    // The link is back: the board syncs by itself, the badge goes, the missed change appears.
    await context.setOffline(false);
    await expect(row(page)).toHaveText('302', { timeout: 20_000 });
    await expect(badge(page)).toHaveText('', { timeout: 20_000 });
  } finally {
    await context.close();
  }
});

test('9.2: the internet is off for 1 hour (a reload in the middle), then the board syncs by itself', async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const { context, page } = await bootBoard(browser, { fakeClock: true });
  let hellos = 0;
  page.on('websocket', (ws) =>
    ws.on('framereceived', (f) => void (String(f.payload).includes('"hello"') && hellos++)),
  );
  try {
    const tLoaded = Date.now();
    // The whole link goes: HTTP fails and the open socket is cut.
    await context.setOffline(true);
    board.setApi(null);
    board.drop();
    await api.setCabinet(doctorId, '305');

    // One hour of the page's clock, in steps, so the retry loops really run during it.
    const hour = async () => {
      for (let i = 0; i < 6; i++) await page.clock.fastForward('05:00');
    };
    await hour();
    await expect(row(page)).toHaveText('301');
    await expect(badge(page)).toHaveText(/^Офлайн з \d\d:\d\d$/);
    await page.reload();
    await expect(row(page)).toHaveText('301');
    await hour();
    await expect(row(page)).toHaveText('301');
    await expect(badge(page)).toHaveText(/^Офлайн з \d\d:\d\d$/);
    await expect(page.locator('.pair-code')).toHaveCount(0);
    const shown = (await badge(page).innerText()).replace('Офлайн з ', '');
    expect(minutesBetween(tLoaded - 60_000, Date.now()), 'the time of the last answer').toContain(
      shown,
    );

    // The link is back; nobody touches the screen.
    board.setApi(apiUrl());
    await context.setOffline(false);
    await expect(row(page)).toHaveText('305', { timeout: 35_000 });
    await expect(badge(page)).toHaveText('', { timeout: 35_000 });
    // And the live channel is back too: the next change takes no more than 5 s.
    await expect.poll(() => hellos, { timeout: 35_000 }).toBeGreaterThanOrEqual(1);
    await api.setCabinet(doctorId, '306');
    await expect(row(page)).toHaveText('306', { timeout: 5_000 });
  } finally {
    await context.close();
  }
});

test('offline cold start: a saved state older than 24 h is not shown, one just inside 24 h is', async ({
  browser,
}) => {
  const { context, page } = await bootBoard(browser);
  try {
    await context.setOffline(true);

    // 23 h 50 min old: still shown, with the badge.
    await setSavedAt(page, Date.now() - (23 * 60 + 50) * 60_000);
    await page.reload();
    await expect(row(page)).toHaveText('301');
    await expect(badge(page)).toHaveText(/^Офлайн з \d\d:\d\d$/);

    // 25 h old: dropped. No schedule, no stale badge, and the record is deleted.
    await setSavedAt(page, Date.now() - 25 * 3_600_000);
    await page.reload();
    await expect(page.locator('.board')).toHaveCount(0);
    await expect(page.getByText(DOCTOR)).toHaveCount(0);
    await expect(page.getByText(/Офлайн з/)).toHaveCount(0);
    await expect(page.locator('#root > *')).not.toHaveCount(0); // the shell did start (not a dead page)
    await expect.poll(() => savedRecord(page)).toBeNull();

    // And the worker did not keep an old copy of the data anywhere else.
    expect(
      await page.evaluate(async () => {
        const names = await caches.keys();
        let hit = false;
        for (const n of names)
          for (const r of await (await caches.open(n)).keys()) hit ||= /\/api\//.test(r.url);
        return hit;
      }),
    ).toBe(false);
  } finally {
    await context.close();
  }
});

test('offline cold start: the saved state of another token is never shown', async ({ browser }) => {
  const { context, page } = await bootBoard(browser);
  try {
    await context.setOffline(true);
    // The screen is re-paired (a different token) while the saved copy of the old pairing remains.
    await page.evaluate(
      (t) => localStorage.setItem('medtablo.screenToken', t),
      `st_${'b'.repeat(43)}`,
    );
    await page.reload();
    await expect(page.locator('.board')).toHaveCount(0);
    await expect(page.getByText(DOCTOR)).toHaveCount(0);
    await expect(page.locator('#root > *')).not.toHaveCount(0); // the shell did start (not a dead page)
  } finally {
    await context.close();
  }
});

test('a service worker update while the board is online changes nothing for the viewer and offline start still works', async ({
  browser,
}) => {
  const { context, page } = await bootBoard(browser);
  try {
    let navigations = 0;
    page.on('framenavigated', (f) => {
      if (f === page.mainFrame()) navigations++;
    });
    await page.evaluate(() => {
      (window as unknown as { __cc: number }).__cc = 0;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        (window as unknown as { __cc: number }).__cc++;
      });
    });

    // A new deploy: sw.js differs by a byte; the browser installs it and the new worker takes over.
    board.setSw('sw.js', '\n// build 2\n');
    await page.evaluate(
      async () => void (await navigator.serviceWorker.getRegistration())?.update(),
    );
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __cc: number }).__cc))
      .toBeGreaterThan(0);

    // Still the same board, still live: a change arrives; no reload happened; one worker, one cache.
    await api.setCabinet(doctorId, '303');
    await expect(row(page)).toHaveText('303', { timeout: 5_000 });
    expect(navigations).toBe(0);
    expect(
      await page.evaluate(async () => ({
        regs: (await navigator.serviceWorker.getRegistrations()).length,
        caches: (await caches.keys()).length,
      })),
    ).toEqual({ regs: 1, caches: 1 });

    // The new worker also serves the cold start without the network.
    await expect.poll(() => savedRecord(page)).not.toBeNull();
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator('.board')).toBeVisible();
    await expect(row(page)).toHaveText(/^30[13]$/); // 303 if the save followed the change, else 301
  } finally {
    await context.close();
  }
});

// Task 5.3 (d): the API server restarts while a board is open. The board must keep showing the
// schedule, reconnect without any manual action, and pick up a change made after the restart.
// The spec runs its OWN API process (e2e/support/prod-board.ts `createOwnApi`) on the stack's database,
// so it can stop and start it; the production-built board talks to it through the proxy.
//
// Run:  npx playwright test --project=player-prod e2e/restart.prod.spec.ts
// (with Chromium's libraries on this machine: LD_LIBRARY_PATH=/home/yusig/pwlibs/root/usr/lib/x86_64-linux-gnu)
import { expect, test, type Page } from '@playwright/test';
import { adminApi, pairingCode, type AdminApi } from './support/admin-api.js';
import {
  createOwnApi,
  startBoardServer,
  type BoardServer,
  type OwnApi,
} from './support/prod-board.js';

const DOCTOR = 'Рестарт Тестенко';

let own: OwnApi;
let board: BoardServer;
let api: AdminApi | null = null;
let floorId: string;
let doctorId: string;

test.beforeAll(async () => {
  own = await createOwnApi();
  await own.start();
  board = await startBoardServer({ apiOrigin: own.url, wsOrigin: own.url });
  const a = await adminApi(own.url, own.url);
  await a.clearDoctors();
  floorId = await a.floorId(1);
  await a.dispose();
});
test.beforeEach(async () => {
  board.setApi(own.url);
  api = await adminApi(own.url, own.url);
  await api.clearDoctors();
  doctorId = await api.createDoctor({ floorId, name: DOCTOR, cabinet: '401' });
});
test.afterEach(async () => {
  await api?.dispose();
  api = null;
});
test.afterAll(async () => {
  try {
    const a = await adminApi(own.url, own.url);
    await a.clearDoctors();
    await a.dispose();
  } catch {
    /* the server may be down after a failed test */
  }
  await own.stop();
  await board.close();
});

const row = (page: Page) =>
  page.locator('table.sched:not(.measure) tbody tr', { hasText: DOCTOR }).locator('td.c-cab');

interface Wire {
  sockets: number;
  hellos: number;
  frames: string[];
}
function watch(page: Page): Wire {
  const wire: Wire = { sockets: 0, hellos: 0, frames: [] };
  page.on('websocket', (ws) => {
    wire.sockets++;
    ws.on('framereceived', (f) => {
      const text = String(f.payload);
      wire.frames.push(text);
      if (text.includes('"hello"')) wire.hellos++;
    });
  });
  return wire;
}

async function pairedBoard(browser: import('@playwright/test').Browser) {
  const context = await browser.newContext({ locale: 'uk-UA' });
  const page = await context.newPage();
  const wire = watch(page);
  await page.goto(board.url + '/');
  await api!.pair(await pairingCode(page), 'Prod restart', floorId);
  await expect(row(page)).toHaveText('401');
  await expect.poll(() => wire.hellos).toBe(1);
  await page.waitForLoadState('networkidle');
  return { context, page, wire };
}

test('graceful restart: the board reconnects by itself and a change made after it arrives within 5 s', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { context, page, wire } = await pairedBoard(browser);
  try {
    await api!.dispose();
    await own.stop();
    board.setApi(null); // the proxy answers 502 / refuses upgrades while the server is down
    // The schedule stays while the server is away.
    await expect(row(page)).toHaveText('401');
    await expect(page.locator('.pair-code')).toHaveCount(0);

    await own.start();
    board.setApi(own.url);
    // No manual action: the socket comes back (backoff with jitter) and the server greets it again.
    await expect.poll(() => wire.hellos, { timeout: 45_000 }).toBeGreaterThanOrEqual(2);

    api = await adminApi(own.url, own.url);
    const t0 = Date.now();
    await api.setCabinet(doctorId, '402');
    await expect(row(page)).toHaveText('402', { timeout: 5_000 });
    expect(Date.now() - t0).toBeLessThanOrEqual(5_000);
    expect(wire.frames.some((f) => f.includes('"revoked"'))).toBe(false);
    await expect(page.locator('.pair-code')).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('9.2: a long outage: the socket returns right after the next HTTP answer, not at the end of its back-off', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const { context, page, wire } = await pairedBoard(browser);
  try {
    await api!.dispose();
    await own.stop();
    board.setApi(null);
    // Long enough for the reconnect back-off to reach its 60 s ceiling.
    await page.waitForTimeout(65_000);
    await expect(row(page)).toHaveText('401');

    await own.start();
    board.setApi(own.url);
    const back = Date.now();
    // At most one poll (30 s) + the 3 s spread.
    await expect.poll(() => wire.hellos, { timeout: 35_000 }).toBeGreaterThanOrEqual(2);
    test
      .info()
      .annotations.push({ type: 'socket back after', description: `${Date.now() - back} ms` });
    console.log(`socket back ${Date.now() - back} ms after the server`);
    api = await adminApi(own.url, own.url);
    await api.setCabinet(doctorId, '405');
    await expect(row(page)).toHaveText('405', { timeout: 5_000 });
  } finally {
    await context.close();
  }
});

test('crash (SIGKILL): a change made right after the restart reaches the board without any action', async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const { context, page, wire } = await pairedBoard(browser);
  try {
    await api!.dispose();
    await own.kill();
    board.setApi(null);
    await expect(row(page)).toHaveText('401');

    await own.start();
    api = await adminApi(own.url, own.url);
    // The change lands while the board has not reconnected yet (the proxy is still closed to it).
    await api.setCabinet(doctorId, '403');
    expect(wire.hellos).toBe(1);
    board.setApi(own.url);

    // Reconnect (hello) or the 30 s poll while the socket is down: either way, no manual action, <= 45 s.
    await expect(row(page)).toHaveText('403', { timeout: 45_000 });
    await expect.poll(() => wire.hellos, { timeout: 45_000 }).toBeGreaterThanOrEqual(2);
    // Still the same paired screen: it never fell back to a pairing code.
    await expect(page.locator('.pair-code')).toHaveCount(0);
    expect(wire.frames.some((f) => f.includes('"revoked"'))).toBe(false);

    // And the live channel works again after the crash.
    const t0 = Date.now();
    await api.setCabinet(doctorId, '404');
    await expect(row(page)).toHaveText('404', { timeout: 5_000 });
    expect(Date.now() - t0).toBeLessThanOrEqual(5_000);
  } finally {
    await context.close();
  }
});

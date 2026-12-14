// Task 5.3 (a) and (e): real-time delivery and screen removal, on the PRODUCTION build of the player.
//
// Run:  npx playwright test --project=player-prod e2e/realtime.prod.spec.ts
// (with Chromium's libraries on this machine: LD_LIBRARY_PATH=/home/yusig/pwlibs/root/usr/lib/x86_64-linux-gnu)
//
// The board is the built bundle behind a small proxy (e2e/support/prod-board.ts); the admin is the
// real admin UI. The timing assertions measure from the moment the admin API answers a save.
import { expect, test, type Page } from '@playwright/test';
import { adminApi, pairingCode, type AdminApi } from './support/admin-api.js';
import { loginGate } from './support/login-gate.js';
import { startBoardServer, type BoardServer } from './support/prod-board.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';

const adminUrl = () => process.env.E2E_ADMIN_URL!;
const cabinetUrl = () => process.env.E2E_CABINET_URL!;
const apiUrl = () => process.env.E2E_API_URL!;
const DOCTOR = 'Прод Тестенко';

let board: BoardServer;
let api: AdminApi;
let floorId: string;

test.beforeAll(async () => {
  board = await startBoardServer({ apiOrigin: apiUrl(), wsOrigin: adminUrl() });
  api = await adminApi(apiUrl(), adminUrl());
  await api.clearDoctors();
  floorId = await api.floorId(1);
  await api.createDoctor({ floorId, name: DOCTOR, cabinet: '101' });
});
test.afterAll(async () => {
  await api.clearDoctors().catch(() => {});
  await api.dispose();
  await board.close();
});

interface Wire {
  stateReads: { at: number; conditional: boolean; status: number | null }[];
  frames: string[];
}

/** Records what the board sends to the state endpoint and what the socket tells it. */
function watch(page: Page): Wire {
  const wire: Wire = { stateReads: [], frames: [] };
  page.on('request', (req) => {
    if (new URL(req.url()).pathname !== '/api/player/state') return;
    const read = {
      at: Date.now(),
      conditional: req.headers()['if-none-match'] !== undefined,
      status: null as number | null,
    };
    wire.stateReads.push(read);
    void req.response().then((r) => (read.status = r?.status() ?? null));
  });
  page.on('websocket', (ws) => {
    ws.on('framereceived', (f) => wire.frames.push(String(f.payload)));
  });
  return wire;
}

async function adminLogin(page: Page) {
  await page.goto(cabinetUrl());
  await page.getByLabel('Логін').fill(ADMIN_LOGIN);
  await page.getByLabel('Пароль').fill(ADMIN_PASSWORD);
  await loginGate();
  await page.getByRole('button', { name: 'Увійти' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Розклад' })).toBeVisible();
}

test('5.3a: a cabinet edited in the admin UI reaches the board in 5 s over the WebSocket, with one conditional read', async ({
  browser,
}) => {
  const screen = await browser.newContext({ locale: 'uk-UA' });
  const adminCtx = await browser.newContext({ locale: 'uk-UA' });
  const boardPage = await screen.newPage();
  const admin = await adminCtx.newPage();
  const wire = watch(boardPage);
  try {
    await boardPage.goto(board.url + '/');
    const code = await pairingCode(boardPage);
    await api.pair(code, 'Prod realtime', floorId);
    const row = boardPage.locator('table.sched:not(.measure) tbody tr', { hasText: DOCTOR });
    await expect(row.locator('td.c-cab')).toHaveText('101');
    // The socket is up (the server greets with `hello`) and the first reads are done.
    await expect.poll(() => wire.frames.some((f) => f.includes('"hello"'))).toBe(true);
    await boardPage.waitForLoadState('networkidle');

    await adminLogin(admin);
    await admin.getByRole('button', { name: `Редагувати: ${DOCTOR}` }).click();
    await admin.getByLabel(`Кабінет: ${DOCTOR}`).fill('217');
    const reads = wire.stateReads.length;
    const frames = wire.frames.length;
    const saved = admin.waitForResponse(
      (r) => r.request().method() === 'PATCH' && r.url().includes('/api/doctors/'),
    );
    await admin.getByRole('button', { name: 'Зберегти', exact: true }).click();
    expect((await saved).status()).toBe(200);
    const t0 = Date.now();

    await expect(row.locator('td.c-cab')).toHaveText('217', { timeout: 5_000 });
    const elapsed = Date.now() - t0;
    expect(elapsed, `board updated after ${elapsed} ms`).toBeLessThanOrEqual(5_000);

    // How it got there: a `changed` frame, then exactly one state read, conditional (If-None-Match)
    // and answered 200 with the new body. No polling.
    await expect
      .poll(() => wire.frames.slice(frames).some((f) => f.includes('"changed"')))
      .toBe(true);
    await expect
      .poll(() => wire.stateReads.slice(reads).every((r) => r.status !== null))
      .toBe(true);
    const after = wire.stateReads.slice(reads);
    expect(after.map((r) => ({ c: r.conditional, s: r.status }))).toEqual([{ c: true, s: 200 }]);
  } finally {
    await screen.close();
    await adminCtx.close();
  }
});

test('5.3e: a screen disconnected in the admin UI goes back to a pairing code within 5 s', async ({
  browser,
}) => {
  const screen = await browser.newContext({ locale: 'uk-UA' });
  const adminCtx = await browser.newContext({ locale: 'uk-UA' });
  const boardPage = await screen.newPage();
  const admin = await adminCtx.newPage();
  const wire = watch(boardPage);
  try {
    await boardPage.goto(board.url + '/');
    const code = await pairingCode(boardPage);
    await api.pair(code, 'Prod removed', floorId);
    await expect(boardPage.getByText(DOCTOR, { exact: true }).first()).toBeVisible();
    await expect.poll(() => wire.frames.some((f) => f.includes('"hello"'))).toBe(true);

    await adminLogin(admin);
    await admin.getByRole('link', { name: 'Екрани' }).click();
    await admin.getByRole('button', { name: 'Видалити: Prod removed' }).click();
    const done = admin.waitForResponse(
      (r) => r.request().method() === 'DELETE' && r.url().includes('/api/screens/'),
    );
    await admin
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Видалити', exact: true })
      .click();
    expect((await done).status()).toBe(204);
    const t0 = Date.now();

    // A NEW code (the old pairing is gone) and no schedule on the screen.
    await expect(boardPage.locator('.pair-code')).toBeVisible({ timeout: 5_000 });
    expect(Date.now() - t0).toBeLessThanOrEqual(5_000);
    expect(await pairingCode(boardPage)).not.toBe(code);
    await expect(boardPage.getByText(DOCTOR)).toHaveCount(0);
    expect(wire.frames.some((f) => f.includes('"revoked"'))).toBe(true);

    // The saved copy went with it: a cold start without the network shows no schedule of this screen.
    await screen.setOffline(true);
    await boardPage.reload();
    await expect(boardPage.locator('.board')).toHaveCount(0);
    await expect(boardPage.getByText(DOCTOR)).toHaveCount(0);
  } finally {
    await screen.close();
    await adminCtx.close();
  }
});

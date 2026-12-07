// Milestone acceptance (days 6-9 and 12): ONE alert from the real server sounds the siren on EVERY
// paired screen, each with the shelter of its own floor; a PC browser that still blocks sound shows
// the banner anyway; the siren repeats after 60 s and is cut at «Відбій» (followed by the short all-clear signal); a server restart in the
// middle of a test alert leaves no stuck warning. player-siren.spec.ts covers one board with a mocked API; this one
// uses the production player build, an own API process and the admin test-mode route.
// The sound cannot be heard in a test: WebAudio oscillator start()/stop() calls are recorded.
//
// Run:  npx playwright test --project=player-prod e2e/alert-siren-screens.prod.spec.ts
// (with Chromium's libraries on this machine: LD_LIBRARY_PATH=/home/yusig/pwlibs/root/usr/lib/x86_64-linux-gnu)
import { chromium, expect, test, type Browser, type Page } from '@playwright/test';
import { adminApi, pairingCode, type AdminApi } from './support/admin-api.js';
import {
  createOwnApi,
  startBoardServer,
  type BoardServer,
  type OwnApi,
} from './support/prod-board.js';

const SHELTER_1 = 'Укриття сирени поверх 1';
const SHELTER_2 = 'Укриття сирени поверх 2';
const MARK = 'Натисніть будь-де, щоб увімкнути звук';
const RED = 'ЧЕРВОНИЙ РІВЕНЬ НЕБЕЗПЕКИ';

let own: OwnApi;
let board: BoardServer;
let api: AdminApi;
let floor1: string;
let floor2: string;
const before: Record<string, string> = {};
const screens: string[] = [];

test.beforeAll(async () => {
  own = await createOwnApi();
  await own.start();
  board = await startBoardServer({ apiOrigin: own.url, wsOrigin: own.url });
  api = await adminApi(own.url, own.url);
  floor1 = await api.floorId(1);
  floor2 = await api.floorId(2);
  await api.clearDoctors();
  await api.createDoctor({ floorId: floor1, name: 'Сирена Перший', cabinet: '101' });
  await api.createDoctor({ floorId: floor2, name: 'Сирена Другий', cabinet: '201' });
  const list = (await (await api.ctx.get('/api/floors')).json()) as {
    items: { id: string; shelter: string }[];
  };
  for (const f of list.items) before[f.id] = f.shelter;
  await api.ctx.patch(`/api/floors/${floor1}`, { data: { shelter: SHELTER_1 } });
  await api.ctx.patch(`/api/floors/${floor2}`, { data: { shelter: SHELTER_2 } });
});

test.afterAll(async () => {
  await api.ctx.post('/api/settings/alerts/test', { data: { mode: 'off' } }).catch(() => {});
  for (const id of screens) await api.deleteScreen(id).catch(() => {});
  for (const id of [floor1, floor2])
    await api.ctx.patch(`/api/floors/${id}`, { data: { shelter: before[id] } }).catch(() => {});
  await api.clearDoctors().catch(() => {});
  await api.dispose();
  await own.stop();
  await board.close();
});

type Osc = { at: number; stopCalls: number };
const oscillators = (page: Page) =>
  page.evaluate(() => (window as unknown as { __osc: Osc[] }).__osc);

async function openScreen(browser: Browser, name: string, floorId: string): Promise<Page> {
  const context = await browser.newContext({ locale: 'uk-UA' });
  await context.addInitScript(() => {
    const w = window as unknown as { __osc: Osc[] };
    w.__osc = [];
    const proto = OscillatorNode.prototype;
    const { start, stop } = proto;
    proto.start = function (this: OscillatorNode & { __r?: Osc }, when?: number) {
      this.__r = { at: Date.now(), stopCalls: 0 };
      w.__osc.push(this.__r);
      return start.call(this, when);
    };
    proto.stop = function (this: OscillatorNode & { __r?: Osc }, when?: number) {
      if (this.__r) this.__r.stopCalls++;
      return stop.call(this, when);
    };
  });
  const page = await context.newPage();
  await page.goto(board.url + '/');
  screens.push(await api.pair(await pairingCode(page), name, floorId));
  await expect(page.locator('table.sched:not(.measure)')).toBeAttached({ timeout: 15_000 });
  return page;
}

test('every screen gets the banner, its shelter and the siren; repeat, Відбій, server restart', async () => {
  test.setTimeout(240_000);
  // Kiosk / Android WebView (autoplay allowed) and a plain PC browser (sound locked until a click).
  const kiosk = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const pc = await chromium.launch();
  try {
    const k1 = await openScreen(kiosk, 'siren kiosk 1', floor1);
    const k2 = await openScreen(kiosk, 'siren kiosk 2', floor2);
    const locked = await openScreen(pc, 'siren pc', floor1);
    await expect(locked.getByText(MARK)).toBeVisible();
    for (const p of [k1, k2, locked]) expect(await oscillators(p)).toHaveLength(0);

    const res = await api.ctx.post('/api/settings/alerts/test', { data: { mode: 'red' } });
    expect(res.status(), await res.text()).toBeLessThan(300);

    for (const [p, shelter] of [
      [k1, SHELTER_1],
      [k2, SHELTER_2],
      [locked, SHELTER_1],
    ] as const) {
      await expect(p.getByText(RED).first()).toBeVisible({ timeout: 5_000 });
      await expect(p.locator('.alert-address')).toHaveText(shelter);
    }
    for (const p of [k1, k2])
      await expect.poll(async () => (await oscillators(p)).length, { timeout: 5_000 }).toBe(1);

    // PC: nothing sounded without a click; the click unlocks and the running alert sounds.
    expect(await oscillators(locked)).toHaveLength(0);
    await locked.mouse.click(300, 300);
    await expect(locked.getByText(MARK)).toBeHidden();
    await expect
      .poll(async () => (await oscillators(locked)).length, { timeout: 65_000 })
      .toBeGreaterThanOrEqual(1);

    // The repeat, about 60 s after the first sound (waited for real).
    for (const p of [k1, k2]) {
      await expect.poll(async () => (await oscillators(p)).length, { timeout: 70_000 }).toBe(2);
      const [a, b] = await oscillators(p);
      expect(b!.at - a!.at).toBeGreaterThan(55_000);
      expect(b!.at - a!.at).toBeLessThan(66_000);
    }

    // «Відбій»: the clear screen on every board, the running sound is cut, no further repeat.
    const test_ = async (mode: 'red' | 'off') => {
      const r = await api.ctx.post('/api/settings/alerts/test', { data: { mode } });
      expect(r.status(), await r.text()).toBeLessThan(300);
    };
    await test_('off');
    for (const p of [k1, k2, locked])
      await expect(p.locator('.alert-clear')).toBeVisible({ timeout: 5_000 });
    for (const p of [k1, k2]) {
      // Two siren sounds, then the short "all clear" signal (SPEC 6.4.5).
      await expect.poll(async () => (await oscillators(p)).length, { timeout: 5_000 }).toBe(3);
      const all = await oscillators(p);
      // stop() is scheduled at start; the second call is the cut at the end of the alert.
      expect(all[1]!.stopCalls).toBeGreaterThanOrEqual(2);
      // The signal itself is left to ring out.
      expect(all[2]!.stopCalls).toBe(1);
      await p.waitForTimeout(3_000);
      expect(await oscillators(p)).toHaveLength(all.length);
    }

    // Server restart in the middle of a TEST alert: a test lives in server memory (ADR 0013), so the
    // boards reconnect by themselves and return to the schedule; nobody is left with a stuck warning.
    await test_('red');
    await expect(k1.getByText(RED).first()).toBeVisible({ timeout: 5_000 });
    await api.dispose();
    await own.stop();
    board.setApi(null);
    await expect(k1.getByText(RED).first()).toBeVisible(); // stays while the server is away
    await own.start();
    board.setApi(own.url);
    api = await adminApi(own.url, own.url);
    for (const p of [k1, k2, locked]) {
      await expect(p.locator('table.sched:not(.measure)')).toBeVisible({ timeout: 40_000 });
      await expect(p.locator('.alert-screen')).toHaveCount(0);
    }
    // And the next alert still reaches every board after the restart.
    await test_('red');
    for (const p of [k1, k2, locked])
      await expect(p.getByText(RED).first()).toBeVisible({ timeout: 5_000 });
    await test_('off');
  } finally {
    await kiosk.close();
    await pc.close();
  }
});

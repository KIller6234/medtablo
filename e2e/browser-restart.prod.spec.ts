// Task 9.2: the PC with the board is rebooted, or the browser is closed and opened again. Same
// browser profile on disk (localStorage, IndexedDB, service worker), production build of the player.
// The paired screen must come back by itself, online and without any network. The Android TV box is
// not covered here (its reboot was checked by hand with the customer, docs/PROGRESS.md 2026-12-07).
//
// Run:  npx playwright test --project=player-prod e2e/browser-restart.prod.spec.ts
// (with Chromium's libraries on this machine: LD_LIBRARY_PATH=/home/yusig/pwlibs/root/usr/lib/x86_64-linux-gnu)
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { adminApi, pairingCode, type AdminApi } from './support/admin-api.js';
import { startBoardServer, type BoardServer } from './support/prod-board.js';

const apiUrl = () => process.env.E2E_API_URL!;
const adminUrl = () => process.env.E2E_ADMIN_URL!;
const DOCTOR = 'Перезавантажений Тестенко';

let board: BoardServer;
let api: AdminApi;
let profile: string;
let context: BrowserContext | null = null;

test.beforeAll(async () => {
  board = await startBoardServer({ apiOrigin: apiUrl(), wsOrigin: adminUrl() });
  api = await adminApi(apiUrl(), adminUrl());
  profile = mkdtempSync(path.join(tmpdir(), 'medtablo-e2e-profile-'));
});
test.afterAll(async () => {
  await context?.close().catch(() => {});
  await api?.clearDoctors().catch(() => {});
  await api?.dispose();
  await board?.close();
  if (profile) rmSync(profile, { recursive: true, force: true });
});

const row = (page: Page) =>
  page.locator('table.sched:not(.measure) tbody tr', { hasText: DOCTOR }).locator('td.c-cab');
const badge = (page: Page) => page.locator('.offline-badge');

/** A browser start with the same profile, opening the board's address like an autostart does. */
async function startBrowser(offline = false): Promise<Page> {
  context = await chromium.launchPersistentContext(profile, { locale: 'uk-UA' });
  await context.setOffline(offline);
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(board.url + '/');
  return page;
}
async function shutDown(): Promise<void> {
  await context!.close();
  context = null;
}

test('9.2: closing and reopening the browser brings the paired board back, online and offline', async () => {
  test.setTimeout(120_000);
  await api.clearDoctors();
  const floorId = await api.floorId(1);
  const doctorId = await api.createDoctor({ floorId, name: DOCTOR, cabinet: '501' });

  let page = await startBrowser();
  await api.pair(await pairingCode(page), 'Prod browser restart', floorId);
  await expect(row(page)).toHaveText('501');
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true);
  // A fresh read after the worker took over, so the saved copy surely exists.
  await page.reload();
  await expect(row(page)).toHaveText('501');
  await page.waitForLoadState('networkidle');
  await shutDown();

  // A change while the PC is off; the next start shows it, without a pairing code.
  await api.setCabinet(doctorId, '502');
  page = await startBrowser();
  await expect(row(page)).toHaveText('502');
  await expect(page.locator('.pair-code')).toHaveCount(0);
  await expect(badge(page)).toHaveText('');
  await page.waitForLoadState('networkidle');
  await shutDown();

  // Reboot while the internet is down: page from the service worker, schedule from IndexedDB.
  await api.setCabinet(doctorId, '503');
  board.setApi(null);
  page = await startBrowser(true);
  await expect(row(page)).toHaveText('502');
  await expect(badge(page)).toHaveText(/^Офлайн з \d\d:\d\d$/);
  await expect(page.locator('.pair-code')).toHaveCount(0);

  board.setApi(apiUrl());
  await context!.setOffline(false);
  await expect(row(page)).toHaveText('503', { timeout: 35_000 });
  await expect(badge(page)).toHaveText('', { timeout: 35_000 });
  await shutDown();
});

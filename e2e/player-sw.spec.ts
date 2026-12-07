// Smoke test of the BUILT player with its service worker (task 5.2b): the shell works without
// internet, and the kill switch removes the worker. The API is mocked in the browser, so nothing
// here needs the temporary stack beyond the harness itself.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = `st_${'a'.repeat(43)}`;
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
};

let dist: string;
let server: http.Server;
let base: string;
const served = { sw: 'sw.js' }; // which file answers /sw.js (the operator copies sw-kill.js over it)

test.beforeAll(async () => {
  dist = mkdtempSync(path.join(tmpdir(), 'medtablo-player-prod-'));
  execFileSync('npx', ['vite', 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], {
    cwd: path.join(root, 'apps/player'),
    stdio: 'inherit',
  });
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    let file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (file === 'sw.js') file = served.sw;
    if (
      file.includes('..') ||
      !(readdirSync(dist, { recursive: true }) as string[]).includes(file)
    ) {
      res.writeHead(404).end('not found');
      return;
    }
    const hashed = file.startsWith('assets/');
    res.writeHead(200, {
      'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream',
      'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    res.end(readFileSync(path.join(dist, file)));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
test.afterAll(async () => {
  await new Promise((r) => server.close(r));
  rmSync(dist, { recursive: true, force: true });
});

const STATE = {
  serverTime: new Date().toISOString(),
  organization: { name: 'Лікарня SW', subtitle: '', logoUrl: null },
  floor: { number: 1, name: '' },
  look: { theme: 'blue', largeText: false },
  doctors: [
    {
      id: '1',
      floorNumber: 1,
      spec: 'Терапевт',
      name: 'Іваненко І.І.',
      cabinet: '101',
      hours: ['08:00–14:00', '', '', '', ''],
      note: '',
      isOff: false,
    },
  ],
  languages: [],
  langRotation: { langs: ['uk'], seconds: 15 },
};

async function mockApi(page: Page, net: { up: boolean; apiCalls: string[] }) {
  await page.addInitScript((t) => localStorage.setItem('medtablo.screenToken', t), TOKEN);
  await page.route('**/api/**', (route) => {
    const url = route.request().url();
    net.apiCalls.push(new URL(url).pathname);
    if (!net.up) return route.abort('internetdisconnected');
    if (url.includes('/state'))
      return route.fulfill({
        json: STATE,
        headers: { etag: 'W/"1"', 'cache-control': 'no-store' },
      });
    if (url.includes('pair/status'))
      return route.fulfill({
        json: { status: 'paired', screen: { id: 's', name: 'x', floorId: null } },
      });
    return route.fulfill({ json: { serverTime: new Date().toISOString() } });
  });
}

test('the built board registers its worker, starts offline from the shell, and the kill switch removes it', async ({
  page,
  context,
}) => {
  const net = { up: true, apiCalls: [] as string[] };
  await mockApi(page, net);
  await page.goto(base + '/');
  await expect(page.locator('.board')).toBeVisible();
  await expect(page.locator('.offline-badge')).toHaveText('');

  // The worker installs, takes control, and precaches the shell and the hashed assets.
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  const cached = await page.evaluate(async () => {
    const out: Record<string, string[]> = {};
    for (const k of await caches.keys())
      out[k] = (await (await caches.open(k)).keys()).map((r) => new URL(r.url).pathname);
    return out;
  });
  const names = Object.keys(cached);
  expect(names).toHaveLength(1);
  expect(names[0]).toMatch(/^medtablo-shell-[0-9a-f]{10}$/);
  expect(cached[names[0]!]).toContain('/index.html');
  expect(cached[names[0]!]!.some((p) => p.startsWith('/assets/') && p.endsWith('.js'))).toBe(true);
  // Never the API, never a token.
  expect(JSON.stringify(cached)).not.toMatch(/api|ws|st_a/);

  // The state reached IndexedDB.
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          new Promise<boolean>((resolve) => {
            const open = indexedDB.open('medtablo-player');
            open.onsuccess = () => {
              const db = open.result;
              if (!db.objectStoreNames.contains('kv')) return resolve(false);
              const get = db.transaction('kv').objectStore('kv').get('lastState');
              get.onsuccess = () => resolve(get.result !== undefined);
              get.onerror = () => resolve(false);
            };
            open.onerror = () => resolve(false);
          }),
      ),
    )
    .toBe(true);

  // No internet: reload. The shell comes from the worker, the schedule from IndexedDB.
  net.up = false;
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('.board')).toBeVisible();
  await expect(page.getByText('Іваненко І.І.').first()).toBeVisible();
  await expect(page.locator('.offline-badge')).toHaveText(/^Офлайн з \d\d:\d\d$/);

  // The link is back: the board syncs by itself and the badge goes.
  net.up = true;
  await context.setOffline(false);
  await expect(page.locator('.offline-badge')).toHaveText('', { timeout: 30_000 });

  // Kill switch: the operator copies sw-kill.js over sw.js; the next update check removes the worker.
  served.sw = 'sw-kill.js';
  await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    await reg?.update();
  });
  await expect
    .poll(
      () =>
        page
          .evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)
          .catch(() => -1),
      { timeout: 20_000 },
    )
    .toBe(0);
  await expect.poll(() => page.evaluate(async () => (await caches.keys()).length)).toBe(0);
  // The board still runs (the kill reloaded the page without a worker).
  await expect(page.locator('.board')).toBeVisible();

  // The operator leaves the kill file in place: nothing may reload again (no loop), no worker stays.
  let navigations = 0;
  page.on('framenavigated', (f) => {
    if (f === page.mainFrame()) navigations++;
  });
  await page.waitForTimeout(20_000);
  expect(navigations).toBe(0);
  expect(
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length),
  ).toBe(0);
  expect(await page.evaluate(async () => (await caches.keys()).length)).toBe(0);
  await expect(page.locator('.board')).toBeVisible();
  served.sw = 'sw.js';
});

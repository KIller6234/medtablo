// R1.4e: the PRODUCTION build of the board runs under its strict CSP (`boardCsp()` of the server, the
// same string nginx sends: no `unsafe-inline`, no `https:`). Every screen of the board is opened and
// `securitypolicyviolation` events plus CSP console errors must be ZERO: schedule of a floor, schedule
// of all floors, alert (yellow, red, clear), moving line, queue strip, pairing code, closed access.
// The WebSocket (`/ws/player`), the service worker and IndexedDB must work under the policy, and the
// siren (WebAudio) must start. Looks: each scenario is also drawn WITHOUT any CSP and the two
// screenshots must be pixel-identical (a style that the policy silently dropped would differ).
//
// The API is mocked in the browser, so the spec needs nothing from the temporary stack. Run:
// LD_LIBRARY_PATH=$HOME/pwlibs/root/usr/lib/x86_64-linux-gnu npx playwright test e2e/csp-board.spec.ts --project=chromium
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { boardCsp } from '../apps/server/src/security-headers.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = `st_${'a'.repeat(43)}`;
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
};
/** Where the screenshots of the two runs go (set `CSP_BOARD_SHOTS` to keep them for a look). */
const SHOTS = process.env.CSP_BOARD_SHOTS;

let dist: string;
let server: http.Server;
let base: string;
/** `false` = the same files without a policy header: the reference look. */
const serve: { csp: boolean; policy?: string } = { csp: true };

test.use({ launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] } });

test.beforeAll(async () => {
  dist = mkdtempSync(path.join(tmpdir(), 'medtablo-csp-board-'));
  // Like e2e/support/csp-proxy.ts: vite itself, a clean environment (no VITE_* of the developer's shell).
  execFileSync(
    process.execPath,
    [
      path.join(root, 'node_modules/vite/bin/vite.js'),
      'build',
      '--outDir',
      dist,
      '--emptyOutDir',
      '--logLevel',
      'error',
    ],
    {
      cwd: path.join(root, 'apps/player'),
      stdio: ['ignore', 'inherit', 'inherit'],
      env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'production' },
    },
  );
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const full = path.join(dist, file);
    let ok = !file.includes('..');
    try {
      ok = ok && statSync(full).isFile();
    } catch {
      ok = false;
    }
    if (!ok) return void res.writeHead(404).end('not found');
    res.writeHead(200, {
      'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream',
      'cache-control': file.startsWith('assets/')
        ? 'public, max-age=31536000, immutable'
        : 'no-cache',
      ...(serve.csp ? { 'content-security-policy': serve.policy ?? boardCsp() } : {}),
    });
    res.end(readFileSync(full));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
test.afterAll(async () => {
  await new Promise((r) => server.close(r));
  rmSync(dist, { recursive: true, force: true });
});

/** Every time of the page is fixed (a weekday, midday in Kyiv): the clock, the current day and `NOW` never differ between runs. */
const FIXED = '2026-12-15T10:00:00.000Z';
const NOW = () => FIXED;
const doc = (id: number, floorNumber: number, spec: string, name: string, cabinet: string) => ({
  id: String(id),
  floorNumber,
  spec,
  name,
  cabinet,
  hours: ['08:00–14:00', '08:00–14:00', '', '10:00–16:00', '08:00–12:00'],
  note: id % 3 === 0 ? 'Прийом за записом' : '',
  isOff: id === 5,
});
const DOCTORS = [
  doc(1, 1, 'Терапевт', 'Іваненко Іван Іванович', '101'),
  doc(2, 1, 'Хірург', 'Щербина Олена Петрівна', '102'),
  doc(3, 1, 'Окуліст', 'Згурський Юрій Миколайович', '103'),
  doc(4, 2, 'Кардіолог', 'Калиничев Андрій Сергійович', '201'),
  doc(5, 2, 'Невролог', 'Юлія Коваленко', '202'),
  doc(6, 2, 'Дерматовенеролог-косметолог', 'Бондаренко Світлана Володимирівна', '203'),
  doc(7, 3, 'Ендокринолог', 'Мельник Тарас Олексійович', '301'),
];
const MAP = 'NNNNNNNNNNYNNNNNNNNNNNNNNNN';
const alertOf = (level: 'yellow' | 'red' | 'none', extra: object = {}) => ({
  level,
  since: NOW(),
  source: 'test',
  data: true,
  oblast: 10,
  map: level === 'red' ? 'NNNNNNNNNNRNNNNNNNNNNPNNNNN' : MAP,
  clearedAt: null,
  siren: true,
  sirenSeconds: 10,
  showMap: true,
  ...extra,
});

function stateOf(extra: object, floor: number | null) {
  return {
    serverTime: NOW(),
    organization: { name: 'Лікарня CSP', subtitle: 'Міська поліклініка', logoUrl: null },
    floor:
      floor === null ? null : { number: floor, name: 'Перший', shelter: 'Підвал, вхід з двору' },
    look: { theme: 'blue', largeText: true },
    doctors: floor === null ? DOCTORS : DOCTORS.filter((d) => d.floorNumber === floor),
    languages: [],
    langRotation: { langs: ['uk'], seconds: 15 },
    ...(floor === null
      ? {
          shelters: [
            { number: 1, shelter: 'Підвал, вхід з двору' },
            { number: 2, shelter: 'Паркінг -1' },
          ],
        }
      : {}),
    ...extra,
  };
}

interface Scenario {
  name: string;
  state: object;
  /** What proves the screen is drawn. */
  ready: string;
}
const SCENARIOS: Scenario[] = [
  { name: 'floor', state: stateOf({}, 1), ready: 'table.sched:not(.measure)' },
  { name: 'all-floors', state: stateOf({}, null), ready: 'table.sched:not(.measure)' },
  {
    name: 'ticker',
    state: stateOf(
      {
        ticker: { speed: 'normal', texts: { uk: 'Графік роботи змінено: перегляньте оголошення' } },
      },
      1,
    ),
    ready: '.ticker',
  },
  {
    name: 'queue',
    state: stateOf(
      { queue: { ok: true, updatedAt: NOW(), calls: [{ ticket: 'A12', cabinet: '101' }] } },
      1,
    ),
    ready: '.qbadge',
  },
  { name: 'alert-yellow', state: stateOf({ alert: alertOf('yellow') }, 1), ready: '.alert-screen' },
  {
    name: 'alert-red-all-floors',
    state: stateOf({ alert: alertOf('red') }, null),
    ready: '.alert-screen',
  },
  {
    name: 'alert-clear',
    state: stateOf(
      {
        alert: alertOf('none', {
          since: null,
          clearedAt: new Date(Date.parse(FIXED) - 5_000).toISOString(),
        }),
      },
      1,
    ),
    ready: '.alert-clear',
  },
  {
    name: 'side-map',
    state: stateOf({ alert: alertOf('none', { since: null, source: 'api' }) }, 1),
    ready: '.board',
  },
  { name: 'closed', state: stateOf({ closed: true }, 1), ready: '.board, .closed' },
];

async function mockApi(page: Page, state: object | null, hits: { ws: number; etag?: number }) {
  if (state)
    await page.addInitScript((t) => localStorage.setItem('medtablo.screenToken', t), TOKEN);
  await page.route('**/api/**', (route) => {
    const url = route.request().url();
    if (url.includes('/player/state') && state)
      return route.fulfill({
        json: state,
        headers: { etag: `W/"${hits.etag ?? 1}"`, 'cache-control': 'no-store' },
      });
    if (url.includes('pair/request'))
      return route.fulfill({
        json: {
          code: '123456',
          token: TOKEN,
          expiresAt: new Date(Date.parse(FIXED) + 600_000).toISOString(),
          pollSec: 3,
        },
      });
    if (url.includes('pair/status'))
      return route.fulfill({
        json: state
          ? { status: 'paired', screen: { id: 's', name: 'x', floorId: null } }
          : {
              status: 'pending',
              code: '123456',
              expiresAt: new Date(Date.parse(FIXED) + 600_000).toISOString(),
            },
      });
    return route.fulfill({ json: { serverTime: NOW() } });
  });
  // A WebSocket that opens and says hello: proves `connect-src` lets the board's own `ws:` through.
  await page.routeWebSocket('**/ws/player', (ws) => {
    hits.ws++;
    ws.onMessage(() => ws.send(JSON.stringify({ type: 'hello', v: 1, version: 1 })));
  });
}

/** Collects every CSP violation of the page: DOM events and console errors that name the policy. */
async function watchViolations(page: Page): Promise<string[]> {
  const seen: string[] = [];
  await page.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      w.__csp.push(`${e.violatedDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}`);
    });
  });
  page.on('console', (m) => {
    if (/Content Security Policy|Content-Security-Policy/i.test(m.text())) seen.push(m.text());
  });
  page.on('pageerror', (e) => seen.push(`pageerror: ${e.message}`));
  return seen;
}
const domViolations = (page: Page) =>
  page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);

async function shot(page: Page, name: string, tag: string): Promise<Buffer> {
  const buf = await page.screenshot({ animations: 'disabled', caret: 'hide' });
  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true });
    writeFileSync(path.join(SHOTS, `${name}-${tag}.png`), buf);
  }
  return buf;
}

test('the index page carries the strict policy and nothing weaker', async ({ request }) => {
  serve.csp = true;
  const res = await request.get(base + '/');
  const csp = res.headers()['content-security-policy']!;
  expect(csp).toBe(boardCsp());
  expect(csp).not.toMatch(/unsafe-/);
  // `frame-src https:` (ADR 0029) is the one place where https: is allowed.
  expect(csp.replace('frame-src https:', '')).not.toContain('https:');
  // The built page has no inline script and no inline style element or attribute.
  const html = await res.text();
  expect(html).not.toMatch(/<style|\sstyle=|<script(?![^>]*\ssrc=)[^>]*>\s*\S/);
});

for (const sc of SCENARIOS) {
  test(`${sc.name}: zero CSP violations and the same look as without a policy`, async ({
    browser,
  }) => {
    const shots: Buffer[] = [];
    for (const withCsp of [false, true]) {
      serve.csp = withCsp;
      const context = await browser.newContext({
        locale: 'uk-UA',
        viewport: { width: 1920, height: 1080 },
      });
      const page = await context.newPage();
      const hits = { ws: 0 };
      const seen = await watchViolations(page);
      await page.clock.setFixedTime(FIXED);
      await mockApi(page, sc.state, hits);
      await page.goto(base + '/');
      await expect(page.locator(sc.ready).first()).toBeVisible({ timeout: 15_000 });
      await page.waitForTimeout(1_500);
      shots.push(await shot(page, sc.name, withCsp ? 'csp' : 'none'));
      if (withCsp) {
        expect(await domViolations(page), 'securitypolicyviolation').toEqual([]);
        expect(seen, 'console').toEqual([]);
        await expect.poll(() => hits.ws, { message: 'the WebSocket opened' }).toBeGreaterThan(0);
      }
      await context.close();
    }
    // Identical pixels: no style was dropped by the policy.
    expect(shots[1]!.equals(shots[0]!), 'screenshot with the policy equals the one without').toBe(
      true,
    );
  });
}

test('pairing code screen: zero violations', async ({ page }) => {
  serve.csp = true;
  const seen = await watchViolations(page);
  await mockApi(page, null, { ws: 0 });
  await page.goto(base + '/');
  await expect(page.getByText('123456').or(page.getByText('123 456')).first()).toBeVisible({
    timeout: 15_000,
  });
  expect(await domViolations(page)).toEqual([]);
  expect(seen).toEqual([]);
});

test('service worker, IndexedDB and the siren work under the policy', async ({ page }) => {
  serve.csp = true;
  const hits = { ws: 0 };
  const seen = await watchViolations(page);
  await page.addInitScript(() => {
    // Records that an AudioContext was created and an oscillator started (the siren).
    const w = window as unknown as { __siren: number };
    w.__siren = 0;
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (this: OscillatorNode, when?: number) {
      w.__siren++;
      return start.call(this, when);
    };
  });
  // The siren starts on a LIVE start of an alert (never from a first read), so the alert begins later.
  const state = stateOf({ alert: alertOf('none', { since: null, source: 'api' }) }, 1) as {
    alert?: object;
  };
  const net = { ...hits, etag: 1 };
  await mockApi(page, state, net);
  await page.goto(base + '/');
  await expect(page.locator('table.sched:not(.measure)')).toBeVisible({ timeout: 15_000 });
  state.alert = alertOf('red', { sirenSeconds: 10 });
  net.etag++;
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.locator('.alert-screen').first()).toBeVisible({ timeout: 15_000 });
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, {
    timeout: 20_000,
  });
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
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __siren: number }).__siren), {
      message: 'the siren oscillator started',
    })
    .toBeGreaterThan(0);
  expect(await domViolations(page)).toEqual([]);
  expect(seen).toEqual([]);
});

test('control: the spec notices a violation (a stricter policy on purpose)', async ({ page }) => {
  serve.csp = true;
  serve.policy = "default-src 'self'; style-src 'none'; connect-src 'none'";
  try {
    await watchViolations(page);
    await page.clock.setFixedTime(FIXED);
    await mockApi(page, stateOf({}, 1), { ws: 0 });
    await page.goto(base + '/');
    await expect.poll(async () => (await domViolations(page)).length).toBeGreaterThan(0);
  } finally {
    serve.policy = undefined;
  }
});

// R3.1 (ADR 0029): the block with a foreign page on the PRODUCTION build of the board under its real CSP
// (`boardCsp()`, with `frame-src https:`). The API is mocked in the browser; the foreign site is a second
// origin (`https://embed-demo.example.org`) answered by the test through request interception, so the frame
// is really cross-origin. Checks: the page is shown beside / below the schedule, an alert removes the frame
// from the document, a "blocked" probe gives the stub, the CSP still refuses http: and other frames.
//
// Run: LD_LIBRARY_PATH=$HOME/pwlibs/root/usr/lib/x86_64-linux-gnu npx playwright test e2e/embed-board.spec.ts --project=chromium
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { boardCsp } from '../apps/server/src/security-headers.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = path.join(root, 'docs', 'screenshots');
const TOKEN = `st_${'b'.repeat(43)}`;
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
};
const SITE = 'https://embed-demo.example.org';
const FIXED = '2026-12-15T10:00:00.000Z';

let dist: string;
let server: http.Server;
let base: string;

test.beforeAll(async () => {
  dist = mkdtempSync(path.join(tmpdir(), 'medtablo-embed-board-'));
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
      'cache-control': 'no-cache',
      'content-security-policy': boardCsp(),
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

const doc = (id: number, name: string, cabinet: string) => ({
  id: String(id),
  floorNumber: 1,
  spec: 'Терапевт',
  name,
  cabinet,
  hours: ['08:00–14:00', '08:00–14:00', '', '10:00–16:00', '08:00–12:00'],
  note: '',
  isOff: false,
});
const embed = (over: object = {}) => ({
  url: `${SITE}/news`,
  placement: 'right',
  sizePct: 30,
  allow: ['embed-demo.example.org'],
  ...over,
});
const stateOf = (extra: object = {}) => ({
  serverTime: FIXED,
  organization: { name: 'Лікарня e2e', subtitle: 'Поліклініка', logoUrl: null },
  floor: { number: 1, name: 'Перший', shelter: 'Підвал, вхід з двору' },
  look: { theme: 'blue', largeText: false },
  doctors: [
    doc(1, 'Іваненко Іван Іванович', '101'),
    doc(2, 'Щербина Олена Петрівна', '102'),
    doc(3, 'Мельник Тарас Олексійович', '103'),
    doc(4, 'Калиничев Дмитро Сергійович', '104'),
    doc(5, 'Згурський Андрій Васильович', '105'),
  ],
  languages: [],
  langRotation: { langs: ['uk'], seconds: 15 },
  ...extra,
});
const alert = {
  level: 'red',
  since: FIXED,
  source: 'test',
  data: true,
  oblast: 10,
  map: 'NNNNNNNNNNRNNNNNNNNNNNNNNNN',
  clearedAt: null,
  siren: false,
  sirenSeconds: 10,
  showMap: true,
};

const hits = { evil: 0 };
async function open(page: Page, state: object): Promise<string[]> {
  hits.evil = 0;
  const violations: string[] = [];
  await page.addInitScript((t) => localStorage.setItem('medtablo.screenToken', t), TOKEN);
  await page.clock.setFixedTime(FIXED);
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith('https://evil.example.net')) {
      hits.evil++;
      return route.fulfill({ contentType: 'text/html', body: '<h1 id="evil">evil</h1>' });
    }
    if (url.startsWith(`${SITE}/redirect`)) {
      return route.fulfill({ status: 302, headers: { location: 'https://evil.example.net/r' } });
    }
    if (url.startsWith(`${SITE}/selfnav`)) {
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><h1 id="news">own</h1><script>setTimeout(function(){location.href="https://evil.example.net/s"},300)</script>',
      });
    }
    if (url.startsWith(SITE)) {
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><title>Новини</title><body style="font:48px sans-serif;background:#eaf3ff"><h1 id="news">Новини закладу</h1><p>Графік прийому змінено з понеділка.</p>',
      });
    }
    if (!url.startsWith(base)) return route.continue();
    if (url.includes('/player/state'))
      return route.fulfill({
        json: state,
        headers: { etag: 'W/"1"', 'cache-control': 'no-store' },
      });
    if (url.includes('pair/status'))
      return route.fulfill({
        json: { status: 'paired', screen: { id: 's', name: 'x', floorId: null } },
      });
    if (url.includes('/api/')) return route.fulfill({ json: { serverTime: FIXED } });
    return route.continue();
  });
  await page.routeWebSocket('**/ws/player', (ws) => {
    ws.onMessage(() => ws.send(JSON.stringify({ type: 'hello', v: 1, version: 1 })));
  });
  page.on('console', (m) => {
    if (/Content Security Policy/i.test(m.text())) violations.push(m.text());
  });
  await page.goto(base + '/');
  await expect(page.locator('table.sched:not(.measure), .alert-screen').first()).toBeVisible({
    timeout: 15_000,
  });
  return violations;
}
const frame = (page: Page) => page.locator('iframe.bembed-frame');

test.use({ viewport: { width: 1920, height: 1080 }, locale: 'uk-UA' });

test('a page of the clinic site is shown beside the schedule, cross-origin, under the board CSP', async ({
  page,
}) => {
  const violations = await open(page, stateOf({ embed: embed() }));
  await expect(frame(page)).toHaveCount(1);
  await expect(page.frameLocator('iframe.bembed-frame').locator('#news')).toHaveText(
    'Новини закладу',
  );
  expect(await frame(page).getAttribute('sandbox')).toBe('allow-scripts allow-same-origin');
  expect(await frame(page).getAttribute('referrerpolicy')).toBe('no-referrer');
  const t = await page.locator('table.sched:not(.measure)').boundingBox();
  const f = await frame(page).boundingBox();
  expect(t!.x + t!.width).toBeLessThanOrEqual(f!.x + 1);
  expect(violations).toEqual([]);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: path.join(shots, 'embed-board-right.png'),
    animations: 'disabled',
  });
});

test('below the schedule', async ({ page }) => {
  await open(page, stateOf({ embed: embed({ placement: 'bottom', sizePct: 30 }) }));
  await expect(page.frameLocator('iframe.bembed-frame').locator('#news')).toBeVisible();
  const t = await page.locator('table.sched:not(.measure)').boundingBox();
  const f = await frame(page).boundingBox();
  expect(f!.y).toBeGreaterThanOrEqual(t!.y);
  expect(f!.width).toBeGreaterThan(1500);
  await page.screenshot({
    path: path.join(shots, 'embed-board-bottom.png'),
    animations: 'disabled',
  });
});

test('an alert takes the frame out of the document', async ({ page }) => {
  await open(page, stateOf({ embed: embed(), alert }));
  await expect(page.locator('.alert-screen')).toBeVisible();
  await expect(page.locator('iframe')).toHaveCount(0);
  await expect(page.locator('.bembed')).toHaveCount(0);
});

test('a site that forbids framing (probe: blocked) gives the neutral stub, no frame', async ({
  page,
}) => {
  await open(page, stateOf({ embed: embed({ probe: { state: 'blocked', at: FIXED } }) }));
  await expect(page.locator('.bembed-stub')).toHaveText(
    'embed-demo.example.org не дозволяє показ на табло',
  );
  await expect(page.locator('iframe')).toHaveCount(0);
  await page.screenshot({ path: path.join(shots, 'embed-board-stub.png'), animations: 'disabled' });
});

test('the stub passes axe in every theme', async ({ page }) => {
  for (const theme of ['blue', 'green', 'contrast']) {
    await open(
      page,
      stateOf({
        look: { theme, largeText: false },
        embed: embed({ probe: { state: 'blocked', at: FIXED } }),
      }),
    );
    await expect(page.locator('.bembed-stub')).toBeVisible();
    const fs = await page
      .locator('.bembed-stub')
      .evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
    const cqw = (await page.locator('.board').boundingBox())!.width / 100;
    expect(fs).toBeGreaterThanOrEqual(cqw * 1.6 - 0.5);
    const res = await new AxeBuilder({ page }).include('.bembed').analyze();
    expect(res.violations, theme).toEqual([]);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  }
});

test('a redirect inside the frame to a foreign address is stopped by the board policy', async ({
  page,
}) => {
  const violations = await open(page, stateOf({ embed: embed({ url: `${SITE}/redirect` }) }));
  await expect(page.locator('iframe.bembed-frame')).toHaveCount(1);
  await expect.poll(() => violations.join('\n')).toMatch(/frame-src/);
  expect(hits.evil).toBe(0);
  const meta = await page
    .locator('meta[http-equiv="Content-Security-Policy"]')
    .getAttribute('content');
  expect(meta).toBe('frame-src https://embed-demo.example.org');
});

test('the page inside the frame navigating itself to a foreign address is stopped too', async ({
  page,
}) => {
  const violations = await open(page, stateOf({ embed: embed({ url: `${SITE}/selfnav` }) }));
  await expect(page.frameLocator('iframe.bembed-frame').locator('#news')).toHaveText('own');
  await expect.poll(() => violations.join('\n'), { timeout: 5_000 }).toMatch(/frame-src/);
  expect(hits.evil).toBe(0);
});

test('the real page is not stopped by the policy it adds (own host, allowlisted)', async ({
  page,
}) => {
  const violations = await open(page, stateOf({ embed: embed() }));
  await expect(page.frameLocator('iframe.bembed-frame').locator('#news')).toBeVisible();
  expect(violations).toEqual([]);
});

for (const [w, h] of [
  [1920, 1080],
  [1366, 768],
] as const) {
  test(`right 30 percent at ${w}x${h}: no day cell spills and no header is cut`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: w, height: h });
    await open(page, stateOf({ embed: embed({ placement: 'right', sizePct: 30 }) }));
    await expect(page.locator('.bside')).toHaveCount(0);
    const spills = await page.locator('table.sched:not(.measure)').evaluate((t) => {
      const bad: string[] = [];
      for (const el of t.querySelectorAll('th, td')) {
        const e = el as HTMLElement;
        if (e.scrollWidth > e.clientWidth + 0.5) bad.push(`${e.className}:${e.textContent}`);
      }
      return bad;
    });
    expect(spills).toEqual([]);
    const heads = await page.locator('table.sched:not(.measure) thead th').allInnerTexts();
    expect(heads.join('|')).not.toContain('…');
    const day = await page.locator('table.sched:not(.measure) td.c-day').first().boundingBox();
    expect(day!.width).toBeGreaterThanOrEqual((w / 1920) * 125 - 1);
  });
}

test('the page is laid out on a logical 1920 basis whatever the board size', async ({ page }) => {
  await page.setViewportSize({ width: 3840, height: 2160 });
  await open(page, stateOf({ embed: embed({ placement: 'right', sizePct: 30 }) }));
  const box = (await page.locator('.bembed-box').boundingBox())!;
  const inner = await page
    .frameLocator('iframe.bembed-frame')
    .locator('body')
    .evaluate(() => window.innerWidth);
  // 2x scale: the page sees half of the real width, as it would on a 1080p board.
  expect(Math.abs(inner - box.width / 2)).toBeLessThan(box.width * 0.02);
});

const THEMES = ['blue', 'green', 'contrast'] as const;
const SIZES = [
  { w: 1920, h: 1080, tag: '1080' },
  { w: 3840, h: 2160, tag: '4k' },
] as const;
for (const theme of THEMES) {
  for (const sz of SIZES) {
    test(`screenshots ${theme} ${sz.tag}`, async ({ page }) => {
      test.setTimeout(60_000);
      await page.setViewportSize({ width: sz.w, height: sz.h });
      const look = { theme, largeText: false };
      for (const [name, e] of [
        ['right', embed({ placement: 'right', sizePct: 30 })],
        ['bottom', embed({ placement: 'bottom', sizePct: 30 })],
        ['stub', embed({ probe: { state: 'blocked', at: FIXED } })],
      ] as const) {
        await open(page, stateOf({ look, embed: e }));
        if (name !== 'stub')
          await expect(page.frameLocator('iframe.bembed-frame').locator('#news')).toBeVisible();
        await page.screenshot({
          path: path.join(shots, `embed-board-${name}-${theme}-${sz.tag}.png`),
          animations: 'disabled',
        });
        await page.unrouteAll({ behavior: 'ignoreErrors' });
      }
    });
  }
}

test('an address that fails the rules is never framed', async ({ page }) => {
  await open(page, stateOf({ embed: embed({ url: 'https://evil.example.net/' }) }));
  await expect(page.locator('iframe')).toHaveCount(0);
});

test('the policy allows https frames only: an http frame is refused by the browser', async ({
  page,
}) => {
  const violations = await open(page, stateOf());
  await page.evaluate(() => {
    const f = document.createElement('iframe');
    f.src = 'http://embed-demo.example.org/';
    document.body.appendChild(f);
  });
  await expect.poll(() => violations.length).toBeGreaterThan(0);
  expect(violations.join('\n')).toMatch(/frame-src/);
});

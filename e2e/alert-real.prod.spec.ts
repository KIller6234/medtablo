// Task 6.7, the REAL alert path: the server polls a local fake of alerts.in.ua (never the real
// service). The organization's oblast turns red upstream -> after the poll that sees it, the open
// boards of that organization show the red warning within 5 s, with the shelter of their floor and
// WITHOUT the «ТЕСТ» mark (source `api`); a board of another organization (another oblast) is
// untouched; when upstream clears, the boards show «ВІДБІЙ…». The boards are the PRODUCTION build
// of the player behind the board proxy (service worker, IndexedDB).
//
// The poll interval is the server's 30 s (not configurable from the environment), so the spec waits
// for the fake to SEE the next request (a polling expect on its request log) and measures from it.
//
// Run: LD_LIBRARY_PATH=/home/yusig/pwlibs/root/usr/lib/x86_64-linux-gnu npx playwright test --project=player-prod e2e/alert-real.prod.spec.ts
import {
  expect,
  request,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import { adminApi, pairingCode, type AdminApi } from './support/admin-api.js';
import { startAlertsApi, type AlertsApi } from './support/alerts-api.js';
import { loginGate } from './support/login-gate.js';
import { startBoardServer, type BoardServer } from './support/prod-board.js';
import {
  createSecondOrg,
  ORG2_LOGIN,
  ORG2_PASSWORD,
  type SecondOrg,
} from './support/second-org.js';

const OBLAST = 10; // the demo organization's oblast (seed)
const OTHER_OBLAST = 5;
const SHELTER_1 = 'Підвал корпусу А, вхід 1 (e2e real)';
const SHELTER_2 = 'Паркінг під корпусом Б (e2e real)';
const DOC = 'Реальний Лікарович';
const T = {
  title: 'УВАГА! ОГОЛОШЕНО ПОВІТРЯНУ ТРИВОГУ',
  red: 'ЧЕРВОНИЙ РІВЕНЬ НЕБЕЗПЕКИ',
  yellow: 'ЖОВТИЙ РІВЕНЬ НЕБЕЗПЕКИ',
  go: 'ПРОСИМО ПРОЙТИ ДО НАЙБЛИЖЧОГО УКРИТТЯ',
  clear: 'ВІДБІЙ ПОВІТРЯНОЇ ТРИВОГИ',
};

const adminUrl = () => process.env.E2E_ADMIN_URL!;
const apiUrl = () => process.env.E2E_API_URL!;

let org2: SecondOrg;
let own: AlertsApi;
let board: BoardServer;
let api: AdminApi;
let mainApi: AdminApi;
let floor1: string;
let floor2: string;
const shelterBefore: Record<string, string> = {};
const screens: string[] = [];
const contexts: BrowserContext[] = [];

function quiet(): string[] {
  return 'N'.repeat(27).split('');
}
const oblasts = (marks: Record<number, string>) => {
  const a = quiet();
  for (const [i, m] of Object.entries(marks)) a[Number(i)] = m;
  return a.join('');
};

test.beforeAll(async () => {
  mainApi = await adminApi(apiUrl(), adminUrl());
  floor1 = await mainApi.floorId(1);
  floor2 = await mainApi.floorId(2);
  const list = (await (await mainApi.ctx.get('/api/floors')).json()) as {
    items: { id: string; shelter: string }[];
  };
  for (const f of list.items) shelterBefore[f.id] = f.shelter;
  await mainApi.ctx.patch(`/api/floors/${floor1}`, { data: { shelter: SHELTER_1 } });
  await mainApi.ctx.patch(`/api/floors/${floor2}`, { data: { shelter: SHELTER_2 } });
  await mainApi.clearDoctors();
  await mainApi.createDoctor({ floorId: floor1, name: DOC, cabinet: '101' });
  await mainApi.createDoctor({ floorId: floor2, name: DOC, cabinet: '201' });
  org2 = await createSecondOrg(OTHER_OBLAST);
  own = await startAlertsApi();
  board = await startBoardServer({ apiOrigin: own.url, wsOrigin: own.url });
  api = await adminApi(own.url, own.url);
});

test.afterAll(async () => {
  for (const c of contexts.splice(0)) await c.close().catch(() => {});
  for (const id of screens) await api?.deleteScreen(id).catch(() => {});
  await mainApi?.clearDoctors().catch(() => {});
  for (const [id, shelter] of Object.entries(shelterBefore))
    await mainApi?.ctx.patch(`/api/floors/${id}`, { data: { shelter } }).catch(() => {});
  await api?.dispose();
  await mainApi?.dispose();
  await board?.close();
  await own?.stop();
  await org2?.remove().catch(() => {});
});

async function openBoard(
  browser: Browser,
  ctx: AdminApi['ctx'],
  name: string,
  floorId: string | null,
): Promise<Page> {
  const context = await browser.newContext({ locale: 'uk-UA' });
  contexts.push(context);
  const page = await context.newPage();
  await page.goto(board.url + '/');
  const res = await ctx.post('/api/screens/pair', {
    data: { code: await pairingCode(page), name, floorId },
  });
  expect(res.status(), await res.text()).toBe(201);
  screens.push(((await res.json()) as { id: string }).id);
  await expect(page.locator('table.sched:not(.measure)')).toBeVisible();
  return page;
}

/** Waits until the fake has answered a request that came after `since` (a poll cycle that saw the change). */
const polledAfter = (since: number) =>
  expect
    .poll(() => own.fake.requests.some((r) => r.at > since), {
      timeout: 45_000,
      message: 'the server polls the fake upstream',
    })
    .toBe(true);

const alertOf = (p: Page) => p.locator('.alert-screen:not(.alert-clear)');

test('real alert: red upstream -> every board of the organization shows it <= 5 s after the poll, own shelter, no ТЕСТ mark; other organization untouched; upstream clear -> Відбій', async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const o2 = await request.newContext({ baseURL: own.url, extraHTTPHeaders: { origin: own.url } });
  await loginGate();
  expect(
    (
      await o2.post('/api/auth/login', { data: { login: ORG2_LOGIN, password: ORG2_PASSWORD } })
    ).status(),
  ).toBe(200);
  const floors2 = (await (await o2.get('/api/floors')).json()) as { items: { id: string }[] };
  const d = await o2.post('/api/doctors', {
    data: {
      floorId: floors2.items[0]!.id,
      spec: 'Терапевт',
      name: 'Чужий Реальнович',
      cabinet: '901',
      hours: ['00:00–23:59', '', '', '', ''],
    },
  });
  expect(d.status(), await d.text()).toBe(201);

  // The poller starts working on the fake: the organizations are quiet.
  own.fake.state.oblasts = oblasts({});
  const b1 = await openBoard(browser, api.ctx, 'real 1', floor1);
  const b2 = await openBoard(browser, api.ctx, 'real 2', floor2);
  const b3 = await openBoard(browser, api.ctx, 'real all', null);
  const b4 = await openBoard(browser, o2, 'real other org', floors2.items[0]!.id);
  for (const b of [b1, b2, b3, b4]) await expect(alertOf(b)).toHaveCount(0);

  // 1. Upstream: the demo organization's oblast turns red (the other organization's does not).
  const changedAt = Date.now();
  own.fake.state.oblasts = oblasts({ [OBLAST]: 'R' });
  await polledAfter(changedAt);
  const polledAt = Date.now();
  for (const [b, address] of [
    [b1, SHELTER_1],
    [b2, SHELTER_2],
    [b3, null],
  ] as const) {
    const a = alertOf(b);
    await expect(a).toBeVisible({ timeout: 5_000 });
    await expect(a).toHaveAttribute('data-alert', 'red');
    await expect(a).toHaveAttribute('data-source', 'api');
    await expect(a.locator('.alert-title')).toHaveText(T.title);
    await expect(a.locator('.alert-level')).toHaveText(T.red);
    await expect(a.locator('.alert-go')).toHaveText(T.go);
    await expect(a.getByTestId('alert-test')).toHaveCount(0); // a real alert has no ТЕСТ mark
    if (address === null)
      await expect(a.locator('.alert-shelter[data-fallback="true"]')).toBeVisible();
    else await expect(a.locator('.alert-address')).toHaveText(address);
  }
  expect(Date.now() - polledAt, 'board reacted within 5 s of the poll').toBeLessThan(5_500);
  // The other organization (oblast 5 is quiet): schedule, no warning.
  await expect(alertOf(b4)).toHaveCount(0);
  await expect(b4.locator('table.sched:not(.measure)')).toContainText('Чужий Реальнович');

  // 2. Escalation seen from the other side: yellow upstream on the next poll replaces red.
  const t1 = Date.now();
  own.fake.state.oblasts = oblasts({ [OBLAST]: 'Y' });
  await polledAfter(t1);
  for (const b of [b1, b2, b3]) {
    await expect(alertOf(b)).toHaveAttribute('data-alert', 'yellow', { timeout: 5_000 });
    await expect(alertOf(b).locator('.alert-level')).toHaveText(T.yellow);
  }

  // 3. Upstream clears: «ВІДБІЙ ПОВІТРЯНОЇ ТРИВОГИ» on every board of the organization.
  const t2 = Date.now();
  own.fake.state.oblasts = oblasts({});
  await polledAfter(t2);
  for (const b of [b1, b2, b3]) {
    await expect(b.locator('.alert-clear h1')).toHaveText(T.clear, { timeout: 5_000 });
    await expect(b.locator('.alert-clear').getByTestId('alert-test')).toHaveCount(0);
  }
  await expect(b4.locator('.alert-clear')).toHaveCount(0);
  await o2.dispose();
});

// Task 6.7: the admin starts «Тест червоний» / «Тест жовтий» / «Відбій» in the admin UI (panel
// «Тест тривоги») and every OPEN board shows the full-screen warning within 5 s with the shelter of
// ITS OWN floor (an all-floors screen lists the shelters by floor, R1.7), the «ТЕСТ»
// mark and the exact texts of CLAUDE.md. A board of ANOTHER organization is not touched. After
// «Відбій» every board shows «ВІДБІЙ ПОВІТРЯНОЇ ТРИВОГИ» and, after 60 s, the schedule returns.
//
// The boards run on the player dev server (the chromium project); the admin is driven through its UI.
// The 60 s is waited for REAL (a polling expect up to 75 s): the page clock cannot be moved without
// also moving the board's server-time offset, so a faked clock would prove nothing about the server's
// `clearedAt`. Test starts are limited by the server to one per 30 s per organization: `startGap()`
// polls until a start is allowed (matters only with --repeat-each).
//
// Run: LD_LIBRARY_PATH=/home/yusig/pwlibs/root/usr/lib/x86_64-linux-gnu npx playwright test --project=chromium e2e/alert-test-mode.spec.ts
import {
  expect,
  request,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import { adminApi, pairingCode, type AdminApi } from './support/admin-api.js';
import { loginGate } from './support/login-gate.js';
import {
  createSecondOrg,
  ORG2_LOGIN,
  ORG2_PASSWORD,
  ORG2_SHELTER,
  type SecondOrg,
} from './support/second-org.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';

const adminUrl = () => process.env.E2E_ADMIN_URL!;
const cabinetUrl = () => process.env.E2E_CABINET_URL!;
const playerUrl = () => process.env.E2E_PLAYER_URL!;
const apiUrl = () => process.env.E2E_API_URL!;

const SHELTER_1 = 'Підвал корпусу А, вхід 1 (e2e)';
const SHELTER_2 = 'Паркінг під корпусом Б, рівень -1 (e2e)';
const DOC_1 = 'Перший Поверхович';
const DOC_O2 = 'Чужий Закладович';
const DOC_2 = 'Другий Поверхович';
const T = {
  title: 'УВАГА! ОГОЛОШЕНО ПОВІТРЯНУ ТРИВОГУ',
  red: 'ЧЕРВОНИЙ РІВЕНЬ НЕБЕЗПЕКИ',
  yellow: 'ЖОВТИЙ РІВЕНЬ НЕБЕЗПЕКИ',
  go: 'ПРОСИМО ПРОЙТИ ДО НАЙБЛИЖЧОГО УКРИТТЯ',
  shelter: 'Найближче укриття:',
  clear: 'ВІДБІЙ ПОВІТРЯНОЇ ТРИВОГИ',
};

let api: AdminApi;
let org2: SecondOrg;
let floor1: string;
let floor2: string;
const shelterBefore: Record<string, string> = {};
const screens: string[] = [];
/** When the last test started (the server allows one start per 30 s per organization). */
let lastStartAt = 0;

interface Board {
  context: BrowserContext;
  page: Page;
}
const boards: Board[] = [];

test.beforeAll(async () => {
  api = await adminApi(apiUrl(), adminUrl());
  floor1 = await api.floorId(1);
  floor2 = await api.floorId(2);
  const list = (await (await api.ctx.get('/api/floors')).json()) as {
    items: { id: string; shelter: string }[];
  };
  for (const f of list.items) shelterBefore[f.id] = f.shelter;
  await api.ctx.patch(`/api/floors/${floor1}`, { data: { shelter: SHELTER_1 } });
  await api.ctx.patch(`/api/floors/${floor2}`, { data: { shelter: SHELTER_2 } });
  await api.clearDoctors();
  await api.createDoctor({ floorId: floor1, name: DOC_1, cabinet: '101' });
  await api.createDoctor({ floorId: floor2, name: DOC_2, cabinet: '201' });
  // The second organization watches ANOTHER oblast (index 5) and has its own shelter and doctor.
  org2 = await createSecondOrg(5);
});

test.afterAll(async ({ browser }) => {
  test.setTimeout(150_000);
  // Stop a test that a failed run left on (a no-op when none runs), then remove everything made here.
  await api.ctx.post('/api/settings/alerts/test', { data: { mode: 'off' } }).catch(() => {});
  // «Відбій» stays on every board of the organization for 60 s (server memory): the next spec must
  // not start inside it. A fresh board shows the schedule only once it is over (openBoard waits).
  try {
    await openBoard(browser, { ctx: api.ctx, name: 'E2E після відбою', floorId: floor1 });
  } finally {
    for (const b of boards.splice(0)) await b.context.close().catch(() => {});
    for (const id of screens) await api.deleteScreen(id).catch(() => {});
    await api.clearDoctors().catch(() => {});
    for (const [id, shelter] of Object.entries(shelterBefore))
      await api.ctx.patch(`/api/floors/${id}`, { data: { shelter } }).catch(() => {});
    await api.dispose();
    await org2?.remove().catch(() => {});
  }
});

test.afterEach(async () => {
  for (const b of boards.splice(0)) await b.context.close().catch(() => {});
});

/** An unpaired board, paired through the API of the given organization. */
async function openBoard(
  browser: Browser,
  who: { ctx: AdminApi['ctx']; name: string; floorId: string | null },
): Promise<Page> {
  const context = await browser.newContext({ locale: 'uk-UA' });
  const page = await context.newPage();
  boards.push({ context, page });
  await page.goto(playerUrl());
  const code = await pairingCode(page);
  const res = await who.ctx.post('/api/screens/pair', {
    data: { code, name: who.name, floorId: who.floorId },
  });
  expect(res.status(), await res.text()).toBe(201);
  screens.push(((await res.json()) as { id: string }).id);
  // A previous test's «Відбій» can still be inside its 60 s window (--repeat-each): wait it out.
  await expect(page.locator('table.sched:not(.measure)')).toBeVisible({ timeout: 75_000 });
  return page;
}

async function org2Api() {
  const ctx = await request.newContext({
    baseURL: apiUrl(),
    extraHTTPHeaders: { origin: adminUrl() },
  });
  await loginGate();
  const login = await ctx.post('/api/auth/login', {
    data: { login: ORG2_LOGIN, password: ORG2_PASSWORD },
  });
  expect(login.status(), 'org2 login').toBe(200);
  return ctx;
}

async function adminUi(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ locale: 'uk-UA' });
  const page = await context.newPage();
  boards.push({ context, page });
  await page.goto(cabinetUrl());
  await page.getByLabel('Логін').fill(ADMIN_LOGIN);
  await page.getByLabel('Пароль').fill(ADMIN_PASSWORD);
  await loginGate();
  await page.getByRole('button', { name: 'Увійти' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Розклад' })).toBeVisible();
  await page.getByRole('link', { name: 'Тривоги' }).click();
  await expect(page.getByRole('heading', { name: 'Тест тривоги' })).toBeVisible();
  return page;
}

/** The server allows one test start per 30 s per organization: poll until the next one is allowed. */
const startGap = () =>
  expect.poll(() => Date.now() - lastStartAt, { timeout: 40_000 }).toBeGreaterThan(31_000);

async function startTest(admin: Page, level: 'red' | 'yellow'): Promise<void> {
  await startGap();
  await admin
    .getByRole('button', { name: level === 'red' ? 'Тест червоний' : 'Тест жовтий' })
    .click();
  const post = admin.waitForResponse(
    (r) => r.url().includes('/api/settings/alerts/test') && r.request().method() === 'POST',
  );
  await admin.getByRole('alertdialog').getByRole('button', { name: 'Запустити тест' }).click();
  expect((await post).status()).toBe(200);
  lastStartAt = Date.now();
  await expect(admin.locator(`[data-test-state="${level}"]`)).toBeVisible();
}

const alertOf = (page: Page) => page.locator('.alert-screen:not(.alert-clear)');
const scheduleOf = (page: Page) => page.locator('table.sched:not(.measure)');

/** Full-screen warning of the given level, checked against CLAUDE.md word for word. */
async function expectWarning(page: Page, level: 'red' | 'yellow', address: string | null) {
  const a = alertOf(page);
  await expect(a).toBeVisible({ timeout: 5_000 });
  await expect(a).toHaveAttribute('data-alert', level);
  await expect(a.locator('.alert-title')).toHaveText(T.title);
  await expect(a.locator('.alert-level')).toHaveText(T[level]);
  await expect(a.locator('.alert-go')).toHaveText(T.go);
  await expect(a.getByTestId('alert-test')).toHaveText('ТЕСТ');
  if (address === null) {
    // R1.7: an all-floors screen lists the shelters by floor ("Поверх N: адреса").
    const list = a.locator('.alert-shelters');
    await expect(list).toBeVisible();
    await expect(list.locator('li', { hasText: SHELTER_1 })).toContainText('Поверх');
    await expect(list.locator('li', { hasText: SHELTER_2 })).toContainText('Поверх');
    await expect(a.locator('.alert-shelter-label')).toHaveCount(0);
  } else {
    await expect(a.locator('.alert-shelter-label')).toHaveText(T.shelter);
    await expect(a.locator('.alert-address')).toHaveText(address);
  }
  await expect(a.locator('.amap, svg').first()).toBeVisible(); // the small map
  // U8_SCREENSHOT=<file>: keeps a picture of the test-mode board with its demo map.
  if (process.env.U8_SCREENSHOT && level === 'red' && address !== null)
    await page.screenshot({ path: process.env.U8_SCREENSHOT });
  // The schedule is not shown under the warning.
  await expect(scheduleOf(page)).toBeHidden();
}

test('red test: every open board shows ITS floor shelter within 5 s; Відбій -> clear screen -> after 60 s the schedule', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const o2 = await org2Api();
  const b1 = await openBoard(browser, { ctx: api.ctx, name: 'E2E поверх 1', floorId: floor1 });
  const b2 = await openBoard(browser, { ctx: api.ctx, name: 'E2E поверх 2', floorId: floor2 });
  const b3 = await openBoard(browser, { ctx: api.ctx, name: 'E2E усі поверхи', floorId: null });
  const floors2 = (await (await o2.get('/api/floors')).json()) as { items: { id: string }[] };
  const d2 = await o2.post('/api/doctors', {
    data: {
      floorId: floors2.items[0]!.id,
      spec: 'Терапевт',
      name: DOC_O2,
      cabinet: '901',
      hours: ['00:00–23:59', '', '', '', ''],
    },
  });
  expect(d2.status(), await d2.text()).toBe(201);
  const b4 = await openBoard(browser, {
    ctx: o2,
    name: 'E2E інший заклад',
    floorId: floors2.items[0]!.id,
  });
  await expect(b1.locator('table.sched:not(.measure)')).toContainText(DOC_1);
  await expect(b1.locator('table.sched:not(.measure)')).not.toContainText(DOC_2);
  await expect(scheduleOf(b4)).toContainText(DOC_O2);
  await expect(scheduleOf(b4)).not.toContainText(DOC_1);

  const admin = await adminUi(browser);
  await startTest(admin, 'red');
  await Promise.all([
    expectWarning(b1, 'red', SHELTER_1),
    expectWarning(b2, 'red', SHELTER_2),
    expectWarning(b3, 'red', null),
  ]);
  // The other organization's board is untouched: still its schedule, no warning, and it never
  // shows another organization's shelter.
  await expect(alertOf(b4)).toHaveCount(0);
  await expect(scheduleOf(b4)).toBeVisible();
  await expect(b4.locator('body')).not.toContainText(SHELTER_1);
  await expect(b4.locator('body')).not.toContainText(ORG2_SHELTER);

  // Відбій.
  await admin.getByRole('button', { name: 'Відбій' }).click();
  for (const b of [b1, b2, b3]) {
    const clear = b.locator('.alert-clear');
    await expect(clear).toBeVisible({ timeout: 5_000 });
    await expect(clear.locator('h1')).toHaveText(T.clear);
    await expect(scheduleOf(b)).toBeHidden();
  }
  await expect(alertOf(b4)).toHaveCount(0);
  await expect(b4.locator('.alert-clear')).toHaveCount(0);
  const clearedAt = Date.now();

  // 60 s later the schedule is back on every board (a polling expect, no sleep).
  await expect(scheduleOf(b1)).toBeVisible({ timeout: 75_000 });
  await expect(scheduleOf(b2)).toBeVisible({ timeout: 5_000 });
  await expect(scheduleOf(b3)).toBeVisible({ timeout: 5_000 });
  const shown = Date.now() - clearedAt;
  expect(shown, 'the clear screen was shown for about 60 s').toBeGreaterThan(50_000);
  await expect(b1.locator('.alert-clear')).toHaveCount(0);
  await expect(b1.locator('table.sched:not(.measure)')).toContainText(DOC_1);
  await o2.dispose();
});

test('yellow test: yellow headline, own-floor shelter, ТЕСТ mark; red -> yellow switch; then Відбій', async ({
  browser,
}) => {
  test.setTimeout(220_000);
  const b1 = await openBoard(browser, { ctx: api.ctx, name: 'E2E жовтий 1', floorId: floor1 });
  const b2 = await openBoard(browser, { ctx: api.ctx, name: 'E2E жовтий 2', floorId: floor2 });
  const admin = await adminUi(browser);

  await startTest(admin, 'yellow');
  await Promise.all([
    expectWarning(b1, 'yellow', SHELTER_1),
    expectWarning(b2, 'yellow', SHELTER_2),
  ]);
  await expect(b1.locator('.alert-screen')).not.toContainText(T.red);

  // A second start (red) replaces the yellow one on the open boards.
  await startTest(admin, 'red');
  await Promise.all([expectWarning(b1, 'red', SHELTER_1), expectWarning(b2, 'red', SHELTER_2)]);

  await admin.getByRole('button', { name: 'Відбій' }).click();
  for (const b of [b1, b2]) {
    await expect(b.locator('.alert-clear h1')).toHaveText(T.clear, { timeout: 5_000 });
  }
  await expect(admin.locator('[data-test-state="off"]')).toBeVisible();
});

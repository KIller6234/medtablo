// R1.7: "Вигляд" (rows per page and flip period, read-only for the editor) and the shelter address
// form of a floor ("востаннє змінив", warning about an empty address). Screenshots for the docs.
//
// Run: LD_LIBRARY_PATH=/home/yusig/pwlibs/root/usr/lib/x86_64-linux-gnu npx playwright test --project=chromium e2e/board-view.spec.ts
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type APIResponse, type Page } from '@playwright/test';
import { adminApi, pairingCode, type AdminApi } from './support/admin-api.js';
import { loginGate } from './support/login-gate.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';

const shots = path.resolve(import.meta.dirname, '..', 'docs', 'screenshots');
const URL = '/api/settings/lang-rotation';
const NOT_SET = null; // back to "not set": the board fills pages by height (other specs rely on it)

let api: AdminApi;
test.beforeAll(async () => {
  api = await adminApi(process.env.E2E_API_URL!, process.env.E2E_ADMIN_URL!);
  await api.ctx.put(URL, { data: { boardView: NOT_SET } });
});
test.afterAll(async () => {
  await api.ctx.put(URL, { data: { boardView: NOT_SET } }).catch(() => {});
  await api.dispose();
});

/**
 * The cabinet API allows 60 writes a minute per user and the whole suite shares one admin, so a
 * burst of writes (this spec makes about 16 in a row) can meet a 429 that is not a failure of the
 * thing under test. A 429 is waited out for the time the server names (`Retry-After`), then the same
 * request is sent again; every other answer, and every assertion after it, is untouched.
 */
async function sendAfterLimit(send: () => Promise<APIResponse>, timeoutMs = 70_000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const res = await send();
    if (res.status() !== 429 || Date.now() > until) return res;
    const wait = Number(res.headers()['retry-after']);
    await new Promise((r) => setTimeout(r, Math.min(Math.max(wait || 1, 1), 15) * 1000));
  }
}

async function signIn(page: Page) {
  await page.goto(process.env.E2E_CABINET_URL!);
  await page.getByLabel('Логін').fill(ADMIN_LOGIN);
  await page.getByLabel('Пароль').fill(ADMIN_PASSWORD);
  await loginGate();
  await page.getByRole('button', { name: 'Увійти' }).click();
}

test('admin sets rows and period on "Вигляд": validation, save, server value, keyboard', async ({
  page,
}) => {
  await signIn(page);
  await page.getByRole('link', { name: 'Вигляд' }).click();
  const rows = page.getByLabel('Рядків на сторінці');
  const form = page.locator('form', { has: rows });
  const secs = page.getByLabel('Період гортання, секунд');
  expect(((await (await api.ctx.get(URL)).json()) as { boardView: unknown }).boardView).toBeNull();
  await expect(rows).toHaveValue('7');
  await expect(secs).toHaveValue('10');

  // Out of range: a message next to the field, nothing is sent.
  await rows.fill('20');
  await form.getByRole('button', { name: 'Зберегти' }).click();
  await expect(rows).toBeFocused();
  await expect(page.getByText('Рядків — ціле число від 3 до 15')).toBeVisible();

  // Keyboard only: Tab from rows to period, Enter submits the form.
  await rows.fill('9');
  await page.keyboard.press('Tab');
  await expect(secs).toBeFocused();
  await secs.fill('25');
  await page.keyboard.press('Enter');
  await expect(page.getByText(/Збережено. Табло оновиться/).first()).toBeVisible();
  const body = (await (await api.ctx.get(URL)).json()) as {
    boardView: { rowsPerPage: number; pageSeconds: number } | null;
  };
  expect(body.boardView).toEqual({ rowsPerPage: 9, pageSeconds: 25 });

  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);
  await page.getByRole('heading', { name: 'Рядки й гортання' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(shots, 'board-view-settings.png') });
});

test('an empty shelter on a floor with screens is warned about; "changed by" appears after a save', async ({
  page,
}) => {
  const floorId = await api.floorId(3);
  const before = await (await api.ctx.get('/api/floors')).json();
  const floor = (before as { items: { id: string; shelter: string }[] }).items.find(
    (f) => f.id === floorId,
  )!;
  await api.ctx.patch(`/api/floors/${floorId}`, { data: { shelter: '' } });
  const board = await page.context().newPage();
  await board.goto(process.env.E2E_PLAYER_URL!);
  const screenId = await api.pair(await pairingCode(board), 'E2E укриття', floorId);
  try {
    await signIn(page);
    await page.getByRole('link', { name: 'Поверхи' }).click();
    await expect(
      page.getByText(/Адреса укриття порожня, а на поверсі є екрани/).first(),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Редагувати: поверх 3' }).click();
    const form = page.getByRole('group', { name: 'Редагування: поверх 3' });
    await form.getByLabel('Адреса укриття: поверх 3').fill('Підвал корпусу В (e2e)');
    await form.getByRole('button', { name: 'Зберегти' }).click();
    await expect(page.getByText(/Востаннє змінив: admin, /).first()).toBeVisible();
    const axeFloors = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(axeFloors.violations.map((v) => v.id)).toEqual([]);
    await page.getByRole('button', { name: 'Редагувати: поверх 3' }).click();
    await expect(
      page
        .getByRole('group', { name: 'Редагування: поверх 3' })
        .getByText(/Востаннє змінив: admin, /),
    ).toBeVisible();
    await page.screenshot({ path: path.join(shots, 'floor-shelter-changed-by.png') });
  } finally {
    await board.close();
    await api.deleteScreen(screenId).catch(() => {});
    await api.ctx.patch(`/api/floors/${floorId}`, { data: { shelter: floor.shelter } });
  }
});

test('the board applies the rows per page; an all-floors screen lists shelters in a test alert', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const floors = (await (await api.ctx.get('/api/floors')).json()) as {
    items: { id: string; number: number; shelter: string }[];
  };
  const before = new Map(floors.items.map((f) => [f.id, f.shelter]));
  const withAddress = floors.items.filter((f) => f.number === 1 || f.number === 2);
  await api.ctx.patch(`/api/floors/${withAddress[0]!.id}`, { data: { shelter: 'Підвал А (e2e)' } });
  await api.ctx.patch(`/api/floors/${withAddress[1]!.id}`, { data: { shelter: '' } });
  const doctorIds: string[] = [];
  for (let i = 0; i < 8; i++)
    doctorIds.push(
      await api.createDoctor({
        floorId: withAddress[0]!.id,
        name: `Рядок Видимий ${i}`,
        cabinet: String(300 + i),
      }),
    );
  await api.ctx.put(URL, { data: { boardView: { rowsPerPage: 3, pageSeconds: 5 } } });
  const context = await browser.newContext({
    locale: 'uk-UA',
    viewport: { width: 1920, height: 1080 },
  });
  const board = await context.newPage();
  await board.goto(process.env.E2E_PLAYER_URL!);
  const screenId = await api.pair(await pairingCode(board), 'E2E усі поверхи R1.7', null);
  try {
    const table = board.locator('table.sched:not(.measure)');
    await expect(table).toBeVisible({ timeout: 20_000 });
    await expect(table.locator('tbody tr')).toHaveCount(3);
    const first = await table.locator('tbody tr').first().innerText();
    await expect
      .poll(async () => table.locator('tbody tr').first().innerText(), { timeout: 15_000 })
      .not.toBe(first);

    await api.ctx.post('/api/settings/alerts/test', { data: { mode: 'red' } });
    const list = board.locator('.alert-shelters');
    await expect(list).toBeVisible({ timeout: 10_000 });
    await expect(list.locator('li', { hasText: 'Підвал А (e2e)' })).toContainText('Поверх 1:');
    await expect(list.locator('li', { hasText: 'Уточніть у персоналу' })).toContainText(
      'Поверх 2:',
    );
    await board.screenshot({ path: path.join(shots, 'alert-all-floors-shelters.png') });
  } finally {
    await api.ctx.post('/api/settings/alerts/test', { data: { mode: 'off' } }).catch(() => {});
    await api.deleteScreen(screenId).catch(() => {});
    for (const id of doctorIds) await api.ctx.delete(`/api/doctors/${id}`).catch(() => {});
    for (const [id, shelter] of before)
      await api.ctx.patch(`/api/floors/${id}`, { data: { shelter } });
    await context.close();
  }
});

test('an all-floors alert with many long addresses is paged, never cut off (screenshot)', async ({
  browser,
}) => {
  test.setTimeout(200_000);
  const floors = (await (await api.ctx.get('/api/floors')).json()) as {
    items: { id: string; number: number; shelter: string }[];
  };
  const before = new Map(floors.items.map((f) => [f.id, f.shelter]));
  const created: string[] = [];
  const context = await browser.newContext({
    locale: 'uk-UA',
    viewport: { width: 1920, height: 1080 },
  });
  const board = await context.newPage();
  await board.goto(process.env.E2E_PLAYER_URL!);
  let screenId = '';
  try {
    for (const f of floors.items)
      expect(
        (
          await sendAfterLimit(() =>
            api.ctx.patch(`/api/floors/${f.id}`, {
              data: {
                shelter: `Підвал ${f.number}: ${'дуже довга адреса укриття, '.repeat(18)}`.slice(
                  0,
                  480,
                ),
              },
            }),
          )
        ).status(),
      ).toBe(200);
    for (let n = 10; n < 22; n++) {
      const r = await sendAfterLimit(() =>
        api.ctx.post('/api/floors', {
          data: {
            number: n,
            shelter: `Паркінг ${n}: ${'довга адреса, '.repeat(30)}`.slice(0, 480),
          },
        }),
      );
      if (r.status() === 201) created.push(((await r.json()) as { id: string }).id);
    }
    const code = await pairingCode(board);
    const paired = await sendAfterLimit(() =>
      api.ctx.post('/api/screens/pair', {
        data: { code, name: 'E2E довгий список', floorId: null },
      }),
    );
    expect(paired.status(), await paired.text()).toBe(201);
    screenId = ((await paired.json()) as { id: string }).id;
    await expect(board.locator('.pair-code')).toBeHidden({ timeout: 20_000 });
    // A previous test's «Відбій» may still be inside its 60 s window, and test starts are limited
    // to one per 30 s per organization.
    await expect(board.locator('.alert-clear')).toBeHidden({ timeout: 75_000 });
    await expect
      .poll(
        async () =>
          (await api.ctx.post('/api/settings/alerts/test', { data: { mode: 'red' } })).status(),
        { timeout: 45_000, intervals: [2_000] },
      )
      .toBe(200);
    const list = board.locator('.alert-shelters');
    await expect(list).toBeVisible({ timeout: 10_000 });
    await expect(board.locator('.alert-pager')).toBeVisible();
    // Nothing is clipped: the list and the page counter end inside the screen.
    const bottom = await board.locator('.alert-shelterbox-list').evaluate((el) => {
      const last = [...el.children].at(-1)!.getBoundingClientRect().bottom;
      return Math.max(last, el.getBoundingClientRect().bottom);
    });
    expect(bottom).toBeLessThanOrEqual(1080);
    const fontPx = await list.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));
    expect(fontPx).toBeGreaterThanOrEqual(30);
    await board.screenshot({ path: path.join(shots, 'alert-all-floors-many-shelters.png') });
  } finally {
    await api.ctx.post('/api/settings/alerts/test', { data: { mode: 'off' } }).catch(() => {});
    if (screenId) await api.deleteScreen(screenId).catch(() => {});
    for (const id of created) await api.ctx.delete(`/api/floors/${id}`).catch(() => {});
    for (const [id, shelter] of before)
      await api.ctx.patch(`/api/floors/${id}`, { data: { shelter } });
    await context.close();
  }
});

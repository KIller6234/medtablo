// Product `transport` (ADR 0054): the cabinet makes a route, a stop and departures, imports a timetable from .xlsx,
// binds a screen to the stop; the board shows the next departure, a delay and a cancellation as words, and an alert
// covers it. The board is checked in Full HD and 4K in three themes (screenshots in docs/screenshots/transport-*.png).
//
// "Now" is the real time of Kyiv: the departures are one-off trips put some minutes ahead of it (the date is the
// Kyiv date of that moment, so a run near midnight works too).
//
// Run: LD_LIBRARY_PATH=$HOME/pwlibs/root/usr/lib/x86_64-linux-gnu npx playwright test --project=chromium e2e/transport.spec.ts
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';
import writeExcelFile from 'write-excel-file/node';
import { createPrisma } from '../apps/server/src/db.js';
import { DEMO_ORG_ID } from '../apps/server/src/seed.js';
import { adminApi, pairingCode, type AdminApi } from './support/admin-api.js';
import { loginGate } from './support/login-gate.js';
import { expectDistinctPictures, expectTheme, setTheme } from './support/theme.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';

const shots = path.resolve(import.meta.dirname, '..', 'docs', 'screenshots');
const cabinetUrl = () => process.env.E2E_CABINET_URL!;
const playerUrl = () => process.env.E2E_PLAYER_URL!;
const apiUrl = () => process.env.E2E_API_URL!;
const adminUrl = () => process.env.E2E_ADMIN_URL!;

const STOP = 'Автовокзал e2e';
const OTHER_STOP = 'Вокзал e2e';
const ROUTE = 'Маршрут e2e';
const IMPORTED = 'Експрес e2e';
const FORMULA = '=1+1';

const withDb = async <T>(work: (db: ReturnType<typeof createPrisma>) => Promise<T>): Promise<T> => {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    return await work(db);
  } finally {
    await db.$disconnect();
  }
};

/** The Kyiv date and time of the moment `minutes` from now. */
function kyivAt(minutes: number): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Kyiv',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(Date.now() + minutes * 60_000));
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    time: `${get('hour')}:${get('minute')}`,
  };
}

let api: AdminApi;
const screens: string[] = [];

test.beforeAll(async () => {
  await withDb(async (db) => {
    await db.entitlement.deleteMany({
      where: { organizationId: DEMO_ORG_ID, productCode: 'transport' },
    });
    await db.entitlement.create({
      data: {
        organizationId: DEMO_ORG_ID,
        productCode: 'transport',
        limits: { screens: 10, branches: 1, users: 10 },
        startsAt: new Date('2026-01-01T00:00:00Z'),
        endsAt: new Date('2100-01-01T00:00:00Z'),
        status: 'active',
        createdBy: 'e2e',
      },
    });
  });
  api = await adminApi(apiUrl(), adminUrl());
});

test.afterAll(async () => {
  for (const id of screens) await api.ctx.delete(`/api/screens/${id}`).catch(() => undefined);
  await api.ctx.post('/api/settings/alerts/test', { data: { mode: 'off' } }).catch(() => undefined);
  await api.dispose();
  await withDb(async (db) => {
    const where = { organizationId: DEMO_ORG_ID };
    await db.transportChange.deleteMany({ where });
    await db.transportDeparture.deleteMany({ where });
    await db.transportRoute.deleteMany({ where });
    await db.transportStop.deleteMany({ where });
    await db.transportHoliday.deleteMany({ where });
    await db.transportSettings.deleteMany({ where });
    await db.entitlement.deleteMany({ where: { ...where, productCode: 'transport' } });
    await db.settings.updateMany({
      where,
      data: { langRotation: { langs: ['uk', 'en'], seconds: 15 } },
    });
    await db.organization.update({ where: { id: DEMO_ORG_ID }, data: { theme: 'blue' } });
  });
});

async function cabinet(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ locale: 'uk-UA' });
  const page = await context.newPage();
  await page.goto(cabinetUrl());
  await page.getByLabel('Логін').fill(ADMIN_LOGIN);
  await page.getByLabel('Пароль').fill(ADMIN_PASSWORD);
  await loginGate();
  await page.getByRole('button', { name: 'Увійти' }).click();
  await page
    .getByRole('navigation', { name: 'Розділи' })
    .getByRole('link', { name: 'Транспорт' })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'Транспорт' })).toBeFocused();
  return page;
}
const section = (page: Page, name: string) =>
  page
    .getByRole('navigation', { name: 'Розділи відправлень' })
    .getByRole('button', { name })
    .click();

async function xlsx(rows: (string | number)[][]): Promise<Buffer> {
  const data = rows.map((r, i) =>
    r.map((v) => ({
      value: v,
      type: typeof v === 'number' ? Number : String,
      ...(i === 0 ? { fontWeight: 'bold' as const } : {}),
    })),
  );
  return writeExcelFile(data, { sheet: 'Розклад' }).toBuffer();
}

async function post<T>(path_: string, data: object): Promise<T> {
  const r = await api.ctx.post(path_, { data });
  expect(r.status(), `${path_} ${JSON.stringify(data)}`).toBeLessThan(300);
  return (await r.json()) as T;
}

test('the cabinet builds a timetable and the board shows it', async ({ browser }) => {
  test.setTimeout(300_000);
  const admin = await cabinet(browser);

  // Stops, then a route.
  await section(admin, 'Зупинки');
  for (const name of [STOP, OTHER_STOP]) {
    await admin.getByLabel('Назва').fill(name);
    await admin.getByRole('button', { name: 'Додати зупинку' }).click();
    await expect(admin.getByRole('cell', { name, exact: true })).toBeVisible();
  }
  await section(admin, 'Маршрути');
  await admin.getByLabel('Номер або назва').fill(ROUTE);
  await admin.getByLabel('Перевізник').fill('Захід-Транс');
  await admin.getByLabel('Напрямок').fill('Київ');
  await admin.getByRole('button', { name: 'Додати маршрут' }).click();
  await expect(admin.getByRole('cell', { name: ROUTE, exact: true })).toBeVisible();

  // A one-off departure by the form, some minutes ahead.
  await section(admin, 'Розклад');
  const soon = kyivAt(25);
  const form = admin
    .locator('form')
    .filter({ has: admin.getByRole('button', { name: 'Додати відправлення' }) });
  await form.getByLabel('Маршрут').selectOption({ label: ROUTE });
  await form.getByLabel('Зупинка').selectOption({ label: STOP });
  await form.getByLabel('Коли їде').selectOption('date');
  await form.getByLabel('Дата').fill(soon.date);
  await form.getByLabel('Відправлення', { exact: true }).fill(soon.time);
  await form.getByLabel('Платформа').fill('3');
  await form.getByRole('button', { name: 'Додати відправлення' }).click();
  await expect(admin.getByRole('cell', { name: soon.time, exact: true })).toBeVisible();

  // The import from .xlsx: an error stops everything, a formula-like comment is data, never a formula.
  const head = ['Маршрут', 'Зупинка', 'Платформа', 'Дні', 'Дата', 'Відправлення', 'Коментар'];
  const file = admin.locator('input[type="file"]');
  await file.setInputFiles({
    name: 'bad.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: await xlsx([head, [IMPORTED, OTHER_STOP, '1', 'Пн-Пт', '', '25:00', '']]),
  });
  await expect(admin.getByRole('alert').filter({ hasText: 'Нічого не збережено' })).toBeVisible();
  await expect(admin.getByRole('button', { name: 'Імпортувати' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  const later = kyivAt(55);
  await file.setInputFiles({
    name: 'ok.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: await xlsx([head, [IMPORTED, OTHER_STOP, '1', '', later.date, later.time, FORMULA]]),
  });
  await expect(admin.getByText(/Файл перевірено: відправлень 1/)).toBeVisible();
  await admin.getByLabel('Режим').selectOption('add');
  await admin.getByRole('button', { name: 'Імпортувати' }).click();
  await expect(admin.getByRole('status').filter({ hasText: 'Імпортовано' })).toBeFocused();
  await expect(admin.getByRole('cell', { name: IMPORTED, exact: true })).toBeVisible();

  // Pair a screen and bind it to the stop from the cabinet.
  const board = await (await browser.newContext({ locale: 'uk-UA' })).newPage();
  await board.goto(playerUrl());
  const code = await pairingCode(board);
  screens.push(await api.pair(code, 'Екран зупинки e2e', null));
  await section(admin, 'Екрани');
  const row = admin.getByRole('row', { name: /Екран зупинки e2e/ });
  await row.getByLabel(/Табло/).selectOption('transport');
  await row.getByLabel(/^Зупинка:/).selectOption({ label: STOP });
  await row.getByRole('button', { name: 'Зберегти' }).click();
  await expect(admin.getByText('Екран Екран зупинки e2e збережено')).toBeVisible();

  // The board: the next departure is the one of this stop; the one of the other stop is not here.
  await expect(board.getByTestId('transport-view')).toBeVisible({ timeout: 30_000 });
  await expect(board.getByTestId('transport-next')).toContainText(soon.time);
  await expect(board.getByTestId('transport-next')).toContainText(ROUTE);
  await expect(board.getByTestId('transport-view')).not.toContainText(IMPORTED);

  // A delay from the cabinet reaches the board, as a word with the minutes.
  await section(admin, 'Розклад');
  const state = admin.getByLabel(new RegExp(`^Стан відправлення ${ROUTE}`));
  await state.selectOption('delayed');
  await admin.getByLabel(new RegExp(`^Затримка, хв: ${ROUTE}`)).fill('20');
  await admin
    .getByRole('button', { name: new RegExp(`^Зберегти стан відправлення ${ROUTE}`) })
    .click();
  await expect(admin.getByText(/змінено на «Затримка»/)).toBeVisible();
  await expect(board.getByTestId('transport-view')).toContainText('Затримка +20 хв', {
    timeout: 15_000,
  });

  // A cancellation too: struck through AND a word.
  await state.selectOption('cancelled');
  await admin
    .getByRole('button', { name: new RegExp(`^Зберегти стан відправлення ${ROUTE}`) })
    .click();
  await expect(admin.getByText(/змінено на «Скасовано»/)).toBeVisible();
  await expect(board.getByTestId('transport-view')).toContainText('Скасовано', {
    timeout: 15_000,
  });

  // An alert covers the board, and goes away after the all-clear.
  await api.ctx.post('/api/settings/alerts/test', { data: { mode: 'red' } });
  await expect(board.locator('.alert-screen')).toBeVisible({ timeout: 15_000 });
  await expect(board.getByTestId('transport-view')).toHaveCount(0);
  await board.screenshot({ path: path.join(shots, 'transport-board-alert.png') });
  await api.ctx.post('/api/settings/alerts/test', { data: { mode: 'off' } });

  // Both languages come round (rotation uk/en); the all-clear notice lasts 60 s first.
  expect(
    (
      await api.ctx.put('/api/settings/lang-rotation', {
        data: { langs: ['uk', 'en'], seconds: 10 },
      })
    ).status(),
  ).toBe(200);
  await expect(board.getByTestId('transport-list').getByRole('columnheader').first()).toHaveText(
    'Time',
    { timeout: 120_000 },
  );

  await admin.context().close();
  await board.context().close();
});

test('the board in three themes at Full HD and 4K, and the cabinet at 360 and 1280', async ({
  browser,
}) => {
  test.setTimeout(540_000);
  const LONG_ROUTE = 'Експрес Київ — Львів через Житомир, Рівне та Броди';
  const LONG_STOP = 'Центральний автовокзал імені Героїв Небесної Сотні';
  const stopA = (await post<{ id: string }>('/api/transport/stops', { name: LONG_STOP })).id;
  const stopB = (await post<{ id: string }>('/api/transport/stops', { name: 'Залізничний вокзал' }))
    .id;
  const routeIds = [
    (
      await post<{ id: string }>('/api/transport/routes', {
        name: LONG_ROUTE,
        carrier: 'Міжнародні перевезення «Захід-Схід-Транс»',
        kind: 'bus',
        destination: 'Львів, автовокзал «Північний» (посадка з боку площі Привокзальної)',
      })
    ).id,
    (
      await post<{ id: string }>('/api/transport/routes', {
        name: 'Інтерсіті-720',
        carrier: 'Укрзалізниця',
        kind: 'train',
        destination: 'Одеса',
      })
    ).id,
    (
      await post<{ id: string }>('/api/transport/routes', {
        name: '7',
        kind: 'tram',
        destination: 'Центр',
      })
    ).id,
  ];
  const statuses = [
    'scheduled',
    'boarding',
    'delayed',
    'cancelled',
    'scheduled',
    'scheduled',
  ] as const;
  for (let i = 0; i < 18; i++) {
    const at = kyivAt(4 + i * 12);
    const status = statuses[i % statuses.length]!;
    await post('/api/transport/departures', {
      routeId: routeIds[i % 3],
      stopId: i % 4 === 3 ? stopB : stopA,
      days: 0,
      date: at.date,
      time: at.time,
      platform: i % 5 === 4 ? '' : String(1 + (i % 4) * 3),
      status,
      ...(status === 'delayed' ? { delayMin: 25 } : {}),
      note: i % 3 === 0 ? 'Посадка за 20 хвилин до відправлення, при собі мати документ' : '',
    });
  }
  const pair = async (name: string, stopId: string | null) => {
    const page = await (await browser.newContext({ locale: 'uk-UA' })).newPage();
    await page.goto(playerUrl());
    const id = await api.pair(await pairingCode(page), name, null);
    screens.push(id);
    expect(
      (
        await api.ctx.patch(`/api/screens/${id}`, {
          data: { template: 'transport', transportStopId: stopId },
        })
      ).status(),
    ).toBe(200);
    await expect(page.getByTestId('transport-view')).toBeVisible({ timeout: 30_000 });
    return page;
  };
  const all = await pair('Усі зупинки теми', null);
  const one = await pair('Одна зупинка теми', stopA);
  await withDb((db) =>
    db.settings.updateMany({
      where: { organizationId: DEMO_ORG_ID },
      data: { langRotation: { langs: ['uk'], seconds: 15 } },
    }),
  );
  expect(
    (
      await api.ctx.put('/api/transport/settings', {
        data: { pageSize: 10, soonMin: 10, horizonHours: 6, groupBy: 'platform' },
      })
    ).status(),
  ).toBe(200);

  const pictures = new Map<string, string[]>();
  for (const theme of ['blue', 'green', 'contrast'] as const) {
    await setTheme(api, theme);
    for (const [w, h, name] of [
      [1920, 1080, 'fullhd'],
      [3840, 2160, '4k'],
    ] as const) {
      for (const [page, file] of [
        [all, 'board'],
        [one, 'stop'],
      ] as const) {
        await page.setViewportSize({ width: w, height: h });
        await page.reload();
        await expect(page.getByTestId('transport-view')).toBeVisible({ timeout: 30_000 });
        await expectTheme(page, theme);
        // The board is named "Відправлення" and states are words.
        // The card "next departure" or, when the page is short, the marked first row.
        await expect(
          page
            .getByTestId('transport-next')
            .or(page.locator('.sector-area > table:not(.sector-measure) .is-lead')),
        ).toBeVisible();
        const clipped = await page.evaluate(() =>
          [...document.querySelectorAll('.transport-body *:not(.sr-only)')]
            .filter(
              (el) =>
                el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow === 'hidden',
            )
            .map((el) => `${el.tagName}.${el.className}`),
        );
        expect(clipped, `${theme} ${name} ${file}`).toEqual([]);
        const overflow = await page.evaluate(() => [
          ...[...document.querySelectorAll<HTMLElement>('.transport-view, .transport-next')]
            .filter((el) => el.scrollHeight > el.clientHeight + 1)
            .map((el) => `${el.className} ${el.scrollHeight}>${el.clientHeight}`),
          ...[...document.querySelectorAll<HTMLElement>('[data-testid="transport-list"]')]
            .filter((el) => {
              const area = el.closest('.sector-area')!.getBoundingClientRect();
              return el.getBoundingClientRect().bottom > area.bottom + 1;
            })
            .map(() => 'transport-list runs out of its area'),
        ]);
        expect(overflow, `${theme} ${name} ${file} fits`).toEqual([]);
        const shotPath = path.join(shots, `transport-${file}-${theme}-${name}.png`);
        await page.screenshot({ path: shotPath });
        pictures.set(`${file}-${name}`, [...(pictures.get(`${file}-${name}`) ?? []), shotPath]);
      }
    }
  }
  for (const [what, files] of pictures) expectDistinctPictures(files, what);
  await setTheme(api, 'blue');
  await one.context().close();
  await all.context().close();

  const admin = await cabinet(browser);
  const sections = [
    'Маршрути',
    'Зупинки',
    'Розклад',
    'Зміни',
    'Особливі дні',
    'Екрани',
    'Параметри',
    'Поля',
  ];
  for (const w of [360, 768, 1280]) {
    await admin.setViewportSize({ width: w, height: 900 });
    for (const name of sections) {
      await section(admin, name);
      await expect(admin.getByRole('heading', { level: 2 }).first()).toBeVisible();
      const wide = await admin.evaluate(() =>
        document.documentElement.scrollWidth > document.documentElement.clientWidth
          ? [...document.querySelectorAll('main *')]
              .filter(
                (el) => el.getBoundingClientRect().right > document.documentElement.clientWidth,
              )
              .slice(0, 5)
              .map((el) => `${el.tagName}.${String(el.className)}`)
          : [],
      );
      expect(wide, `cabinet ${name} ${w}`).toEqual([]);
      if (w <= 760) {
        const sideways = await admin.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>('[role="region"]')]
            .filter((el) => el.scrollWidth > el.clientWidth + 1)
            .map((el) => `${el.getAttribute('aria-label')} ${el.scrollWidth}>${el.clientWidth}`),
        );
        expect(sideways, `table scrolls sideways: ${name} ${w}`).toEqual([]);
      }
      const axe = await new AxeBuilder({ page: admin }).analyze();
      expect(
        axe.violations
          .filter((v) => v.impact === 'serious' || v.impact === 'critical')
          .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
        `axe cabinet ${name} ${w}`,
      ).toEqual([]);
    }
    await section(admin, 'Розклад');
    if (w !== 768) {
      await admin.screenshot({
        path: path.join(shots, `transport-cabinet-${w}.png`),
        fullPage: true,
      });
    }
  }
  // Keyboard: the sections are buttons in the tab order.
  await admin
    .getByRole('navigation', { name: 'Розділи відправлень' })
    .getByRole('button')
    .first()
    .focus();
  await admin.keyboard.press('Tab');
  await expect(
    admin.getByRole('navigation', { name: 'Розділи відправлень' }).getByRole('button').nth(1),
  ).toBeFocused();
  await admin.keyboard.press('Enter');
  await expect(admin.getByRole('heading', { level: 2, name: 'Зупинки' })).toBeVisible();
  await admin.context().close();
});

test('the cabinet works from the keyboard: route edit, a departure state, an import', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const admin = await cabinet(browser);
  // A route is edited by keys alone and the focus comes back to its row action.
  await admin.getByLabel('Номер або назва').fill('Клавіатурний');
  await admin.getByRole('button', { name: 'Додати маршрут' }).press('Enter');
  await expect(admin.getByRole('cell', { name: 'Клавіатурний', exact: true })).toBeVisible();
  const edit = admin.getByRole('button', { name: 'Змінити маршрут Клавіатурний' });
  await edit.focus();
  await admin.keyboard.press('Enter');
  const name = admin
    .getByRole('form', { name: 'Зміна маршруту Клавіатурний' })
    .getByLabel('Номер або назва');
  await expect(name).toBeFocused();
  await name.fill('Клавіатурний 2');
  await admin.keyboard.press('Enter');
  await expect(admin.getByRole('cell', { name: 'Клавіатурний 2', exact: true })).toBeVisible();
  await expect(admin.getByRole('button', { name: 'Змінити маршрут Клавіатурний 2' })).toBeFocused();

  // A stop and a departure; the state is chosen in the select and saved with its own button.
  await section(admin, 'Зупинки');
  await admin.getByLabel('Назва').fill('Зупинка клавіатури');
  await admin.getByRole('button', { name: 'Додати зупинку' }).press('Enter');
  await expect(admin.getByRole('cell', { name: 'Зупинка клавіатури', exact: true })).toBeVisible();
  await section(admin, 'Розклад');
  const soon = kyivAt(30);
  const form = admin
    .locator('form')
    .filter({ has: admin.getByRole('button', { name: 'Додати відправлення' }) });
  await form.getByLabel('Маршрут').selectOption({ label: 'Клавіатурний 2' });
  await form.getByLabel('Зупинка').selectOption({ label: 'Зупинка клавіатури' });
  await form.getByLabel('Коли їде').selectOption('date');
  await form.getByLabel('Дата').fill(soon.date);
  await form.getByLabel('Відправлення', { exact: true }).fill(soon.time);
  await form.getByRole('button', { name: 'Додати відправлення' }).press('Enter');
  const select = admin.getByLabel(/^Стан відправлення Клавіатурний 2/);
  await expect(select).toBeVisible();
  await select.focus();
  await admin.keyboard.press('ArrowDown');
  // Nothing is saved by the arrow keys: the save button appears, and the result is announced in the row.
  const save = admin.getByRole('button', { name: /^Зберегти стан відправлення Клавіатурний 2/ });
  await expect(save).toBeVisible();
  await save.focus();
  await admin.keyboard.press('Enter');
  await expect(admin.getByText(/змінено на «/)).toBeVisible();
  await expect(select).toBeFocused();

  // The import: the file field and the mode are reached by Tab, the button says why it is off.
  const apply = admin.getByRole('button', { name: 'Імпортувати' });
  await expect(apply).toHaveAttribute('aria-disabled', 'true');
  await expect(apply).toHaveAttribute('aria-describedby', 'transport-apply-hint');
  await admin.locator('input[type="file"]').focus();
  await admin.keyboard.press('Tab');
  await expect(admin.getByLabel('Режим')).toBeFocused();
  await admin.context().close();
});

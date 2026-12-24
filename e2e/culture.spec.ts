// Product `culture` (ADR 0053): the cabinet makes an event, a hall and a show, imports a poster from .xlsx,
// binds a screen to the hall; the board shows Now/Next, a cancellation, and an alert covers it. The board is
// checked in Full HD and 4K in three themes (screenshots in docs/screenshots/culture-*.png).
//
// "Now" is the server time of Kyiv: the shows last the whole day and are put on today, so the spec does not
// depend on the hour it runs at.
//
// Run: LD_LIBRARY_PATH=$HOME/pwlibs/root/usr/lib/x86_64-linux-gnu npx playwright test --project=chromium e2e/culture.spec.ts
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';
import writeExcelFile from 'write-excel-file/node';
import { createPrisma } from '../apps/server/src/db.js';
import { seedCultureDemo } from '../apps/server/src/culture/demo-seed.js';
import { DEMO_ORG_ID } from '../apps/server/src/seed.js';
import { adminApi, pairingCode, type AdminApi } from './support/admin-api.js';
import { loginGate } from './support/login-gate.js';
import { expectDistinctPictures, expectTheme, setTheme } from './support/theme.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';

const shots = path.resolve(import.meta.dirname, '..', 'docs', 'screenshots');
const adminUrl = () => process.env.E2E_ADMIN_URL!;
const cabinetUrl = () => process.env.E2E_CABINET_URL!;
const playerUrl = () => process.env.E2E_PLAYER_URL!;
const apiUrl = () => process.env.E2E_API_URL!;

const HALL = 'Зал e2e';
const OTHER_HALL = 'Камерний e2e';
const EVENT = 'Вистава e2e';
const IMPORTED = 'Концерт e2e';
const FORMULA = '=1+1';

const withDb = async <T>(work: (db: ReturnType<typeof createPrisma>) => Promise<T>): Promise<T> => {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    return await work(db);
  } finally {
    await db.$disconnect();
  }
};

/** Today in Kyiv: the date text and the weekday (1 = Monday). */
function kyivToday(): { date: string; weekday: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Kyiv',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  const weekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(get('weekday')) + 1;
  return { date: `${get('year')}-${get('month')}-${get('day')}`, weekday };
}

let api: AdminApi;
const screens: string[] = [];

test.beforeAll(async () => {
  await withDb(async (db) => {
    await db.entitlement.deleteMany({
      where: { organizationId: DEMO_ORG_ID, productCode: 'culture' },
    });
    await db.entitlement.create({
      data: {
        organizationId: DEMO_ORG_ID,
        productCode: 'culture',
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
    await db.cultureShow.deleteMany({ where });
    await db.cultureHoliday.deleteMany({ where });
    await db.cultureEvent.deleteMany({ where });
    await db.cultureVenue.deleteMany({ where });
    await db.cultureSettings.deleteMany({ where });
    await db.entitlement.deleteMany({ where: { ...where, productCode: 'culture' } });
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
    .getByRole('link', { name: 'Культура' })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'Культура' })).toBeFocused();
  return page;
}
const section = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Розділи афіші' }).getByRole('button', { name }).click();

async function xlsx(rows: (string | number)[][]): Promise<Buffer> {
  const data = rows.map((r, i) =>
    r.map((v) => ({
      value: v,
      type: typeof v === 'number' ? Number : String,
      ...(i === 0 ? { fontWeight: 'bold' as const } : {}),
    })),
  );
  return writeExcelFile(data, { sheet: 'Афіша' }).toBuffer();
}

test('the cabinet builds a poster and the board shows it', async ({ browser }) => {
  test.setTimeout(300_000);
  const { date } = kyivToday();
  const [yyyy, mm, dd] = date.split('-');
  const admin = await cabinet(browser);

  // Events (with an age limit), then halls.
  await admin.getByLabel('Назва').fill(EVENT);
  await admin.getByLabel('Вікове обмеження').fill('12+');
  await admin.getByRole('button', { name: 'Додати подію' }).click();
  await expect(admin.getByRole('cell', { name: EVENT, exact: true })).toBeVisible();
  await expect(admin.getByRole('cell', { name: '12+', exact: true })).toBeVisible();
  await section(admin, 'Зали');
  for (const name of [HALL, OTHER_HALL]) {
    await admin.getByLabel('Назва').fill(name);
    await admin.getByRole('button', { name: 'Додати зал' }).click();
    await expect(admin.getByRole('cell', { name, exact: true })).toBeVisible();
  }

  // A show by the form: it lasts the whole day.
  await section(admin, 'Сеанси');
  const form = admin
    .locator('form')
    .filter({ has: admin.getByRole('button', { name: 'Додати сеанс' }) });
  await form.getByLabel('Подія').selectOption({ label: EVENT });
  await form.getByLabel('Зал').selectOption({ label: HALL });
  await form.getByLabel('Дата').fill(date);
  await form.getByLabel('Початок').fill('00:00');
  await form.getByLabel('Кінець').fill('23:59');
  await form.getByLabel('Ціна').fill('250 грн');
  await form.getByRole('button', { name: 'Додати сеанс' }).click();
  await expect(admin.getByRole('cell', { name: '250 грн', exact: true })).toBeVisible();

  // The import from .xlsx: an error stops everything, a formula-like price is data, never a formula.
  const head = ['Подія', 'Зал', 'Дата', 'Початок', 'Кінець', 'Ціна'];
  const file = admin.locator('input[type="file"]');
  await file.setInputFiles({
    name: 'bad.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: await xlsx([head, [IMPORTED, OTHER_HALL, 'не дата', '10:00', '09:00', '']]),
  });
  await expect(admin.getByRole('alert').filter({ hasText: 'нічого не збережено' })).toBeVisible();
  await expect(admin.getByRole('button', { name: 'Імпортувати' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await file.setInputFiles({
    name: 'ok.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: await xlsx([
      head,
      [IMPORTED, OTHER_HALL, `${dd}.${mm}.${yyyy}`, '00:00', '23:59', FORMULA],
    ]),
  });
  await expect(admin.getByText(/Файл перевірено: сеансів 1/)).toBeVisible();
  await admin.getByLabel('Режим').selectOption('add');
  await admin.getByRole('button', { name: 'Імпортувати' }).click();
  await expect(admin.getByRole('status').filter({ hasText: 'Імпортовано' })).toBeFocused();
  await expect(admin.getByRole('cell', { name: IMPORTED, exact: true })).toBeVisible();
  await expect(admin.getByRole('cell', { name: FORMULA, exact: true })).toBeVisible();

  // Pair a screen and bind it to the hall from the cabinet.
  const board = await (await browser.newContext({ locale: 'uk-UA' })).newPage();
  await board.goto(playerUrl());
  const code = await pairingCode(board);
  screens.push(await api.pair(code, 'Екран театру e2e', null));
  await section(admin, 'Екрани');
  const row = admin.getByRole('row', { name: /Екран театру e2e/ });
  await row.getByLabel(/Табло/).selectOption('culture');
  await row.getByLabel(/^Зал:/).selectOption({ label: HALL });
  await row.getByRole('button', { name: 'Зберегти' }).click();
  await expect(admin.getByText('Екран Екран театру e2e збережено')).toBeVisible();

  // The board: Now is the show of the hall; the one of the other hall is not here.
  await expect(board.getByTestId('culture-view')).toBeVisible({ timeout: 30_000 });
  await expect(board.getByTestId('culture-now')).toContainText(EVENT);
  await expect(board.getByTestId('culture-now')).toContainText('12+');
  await expect(board.getByTestId('culture-list')).not.toContainText(IMPORTED);

  // A cancellation from the cabinet reaches the board, as a word.
  await section(admin, 'Сеанси');
  await admin.getByLabel(new RegExp(`^Стан сеансу ${EVENT}`)).selectOption('cancelled');
  await admin.getByRole('button', { name: new RegExp(`^Зберегти стан сеансу ${EVENT}`) }).click();
  await expect(admin.getByText(/змінено на «Скасовано»/)).toBeVisible();
  await expect(board.getByTestId('culture-list')).toContainText('Скасовано', { timeout: 15_000 });

  // An alert covers the poster, and goes away after the all-clear.
  await api.ctx.post('/api/settings/alerts/test', { data: { mode: 'red' } });
  await expect(board.locator('.alert-screen')).toBeVisible({ timeout: 15_000 });
  await expect(board.getByTestId('culture-view')).toHaveCount(0);
  await board.screenshot({ path: path.join(shots, 'culture-board-alert.png') });
  await api.ctx.post('/api/settings/alerts/test', { data: { mode: 'off' } });

  // Both languages come round (rotation uk/en); the all-clear notice lasts 60 s first.
  expect(
    (
      await api.ctx.put('/api/settings/lang-rotation', {
        data: { langs: ['uk', 'en'], seconds: 10 },
      })
    ).status(),
  ).toBe(200);
  await expect(board.getByTestId('culture-now').getByRole('heading')).toHaveText(
    'Now in the hall',
    { timeout: 120_000 },
  );

  await admin.context().close();
  await board.context().close();
});

test('the board in three themes at Full HD and 4K, and the cabinet at 360 and 1280', async ({
  browser,
}) => {
  test.setTimeout(540_000);
  // Independent of the first test: a demo club (a no-op when the first test left its venues).
  await withDb((db) => seedCultureDemo(db, DEMO_ORG_ID));
  const board = await (await browser.newContext({ locale: 'uk-UA' })).newPage();
  await board.goto(playerUrl());
  const code = await pairingCode(board);
  screens.push(await api.pair(code, 'Зали теми', null));
  const list = (await (await api.ctx.get('/api/screens')).json()) as {
    items: { id: string; name: string }[];
  };
  const mine = list.items.find((s) => s.name === 'Зали теми')!;
  expect(
    (
      await api.ctx.patch(`/api/screens/${mine.id}`, {
        data: { template: 'culture', cultureVenueId: null },
      })
    ).status(),
  ).toBe(200);
  await withDb((db) =>
    db.settings.updateMany({
      where: { organizationId: DEMO_ORG_ID },
      data: { langRotation: { langs: ['uk'], seconds: 15 } },
    }),
  );
  await expect(board.getByTestId('culture-view')).toBeVisible({ timeout: 30_000 });

  // One hall with long names, bound to a second screen: the day list must not cut or wrap.
  const LONG = 'Міжнародний фестиваль сучасного театру та хореографії імені Лесі Українки';
  const venueId = await withDb(async (db) => {
    const { date } = kyivToday();
    const v = await db.cultureVenue.create({
      data: {
        organizationId: DEMO_ORG_ID,
        name: 'Велика сцена Національного академічного театру імені Івана Франка',
        sortOrder: 99,
      },
    });
    const ev = await db.cultureEvent.create({
      data: { organizationId: DEMO_ORG_ID, title: LONG, kind: 'Фестиваль', ageLimit: '12+' },
    });
    await db.cultureShow.createMany({
      data: [0, 1, 2].flatMap((day) =>
        [
          '08:00',
          '09:00',
          '10:00',
          '11:00',
          '12:00',
          '13:00',
          '14:00',
          '15:00',
          '16:00',
          '17:00',
          '18:00',
          '19:00',
        ].map((start, i) => ({
          organizationId: DEMO_ORG_ID,
          eventId: ev.id,
          venueId: v.id,
          date: new Date(Date.parse(`${date}T00:00:00.000Z`) + day * 86_400_000),
          startTime: start,
          endTime: `${String(8 + i).padStart(2, '0')}:50`,
          price: '350–1200 грн',
        })),
      ),
    });
    return v.id;
  });
  const venueBoard = await (await browser.newContext({ locale: 'uk-UA' })).newPage();
  await venueBoard.goto(playerUrl());
  const code2 = await pairingCode(venueBoard);
  const venueScreen = await api.pair(code2, 'Зал довгий', null);
  screens.push(venueScreen);
  expect(
    (
      await api.ctx.patch(`/api/screens/${venueScreen}`, {
        data: { template: 'culture', cultureVenueId: venueId },
      })
    ).status(),
  ).toBe(200);
  await expect(venueBoard.getByTestId('culture-view')).toBeVisible({ timeout: 30_000 });

  const pictures = new Map<string, string[]>();
  for (const theme of ['blue', 'green', 'contrast'] as const) {
    await setTheme(api, theme);
    for (const [w, h, name] of [
      [1920, 1080, 'fullhd'],
      [3840, 2160, '4k'],
    ] as const) {
      for (const [page, view, file] of [
        [board, 'culture-view', 'board'],
        [venueBoard, 'culture-view', 'venue'],
      ] as const) {
        await page.setViewportSize({ width: w, height: h });
        await page.reload();
        await expect(page.getByTestId(view)).toBeVisible({ timeout: 30_000 });
        await expectTheme(page, theme);
        // No text is cut: nothing in the board scrolls inside itself, no list row overflows.
        const clipped = await page.evaluate(() => [
          ...[...document.querySelectorAll('.culture-body *:not(.sr-only)')]
            .filter(
              (el) =>
                el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow === 'hidden',
            )
            .map((el) => `${el.tagName}.${el.className}`),
          ...[...document.querySelectorAll('.culture-li')]
            .filter((li) => li.scrollWidth > li.clientWidth + 1)
            .map(() => 'li.culture-li'),
        ]);
        expect(clipped, `${theme} ${name} ${file}`).toEqual([]);
        // Nothing runs out of its box: cards end inside the column, lists inside their area.
        const overflow = await page.evaluate(() => [
          ...[
            ...document.querySelectorAll<HTMLElement>(
              '.culture-card, .culture-day, .culture-left-col',
            ),
          ]
            .filter((el) => el.scrollHeight > el.clientHeight + 1)
            .map((el) => `${el.className} ${el.scrollHeight}>${el.clientHeight}`),
          ...[
            ...document.querySelectorAll<HTMLElement>(
              '[data-testid="culture-list"], [data-testid="culture-all"]',
            ),
          ]
            .filter((el) => {
              const area = el.closest('.sector-area')!.getBoundingClientRect();
              return el.getBoundingClientRect().bottom > area.bottom + 1;
            })
            .map((el) => `${el.dataset.testid} runs out of its area`),
        ]);
        expect(overflow, `${theme} ${name} ${file} fits`).toEqual([]);
        const shotPath = path.join(shots, `culture-${file}-${theme}-${name}.png`);
        await page.screenshot({
          path: shotPath,
        });
        pictures.set(`${file}-${name}`, [...(pictures.get(`${file}-${name}`) ?? []), shotPath]);
      }
    }
  }
  for (const [what, files] of pictures) expectDistinctPictures(files, what);
  await setTheme(api, 'blue');
  await venueBoard.context().close();

  const admin = await cabinet(browser);
  const sections = ['Події', 'Зали', 'Сеанси', 'Вихідні', 'Екрани', 'Параметри', 'Поля'];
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
      // Below 760 px a table is a stack of cards: no table scrolls sideways inside its wrapper.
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
    await section(admin, 'Події');
    if (w !== 768) {
      await admin.screenshot({
        path: path.join(shots, `culture-cabinet-${w}.png`),
        fullPage: true,
      });
    }
  }
  // Keyboard: the sections are buttons in the tab order.
  await admin
    .getByRole('navigation', { name: 'Розділи афіші' })
    .getByRole('button')
    .first()
    .focus();
  await admin.keyboard.press('Tab');
  await expect(
    admin.getByRole('navigation', { name: 'Розділи афіші' }).getByRole('button').nth(1),
  ).toBeFocused();
  await admin.keyboard.press('Enter');
  await expect(admin.getByRole('heading', { level: 2, name: 'Зали' })).toBeVisible();
  await admin.context().close();
  await board.context().close();
});

test('the cabinet works from the keyboard: event edit, a show state, an import', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const { date } = kyivToday();
  const admin = await cabinet(browser);
  // An event is edited by keys alone and the focus comes back to its row action.
  await admin.getByLabel('Назва').fill('Клавіатурна подія');
  await admin.getByRole('button', { name: 'Додати подію' }).press('Enter');
  await expect(admin.getByRole('cell', { name: 'Клавіатурна подія', exact: true })).toBeVisible();
  const edit = admin.getByRole('button', { name: 'Змінити подію Клавіатурна подія' });
  await edit.focus();
  await admin.keyboard.press('Enter');
  const name = admin
    .getByRole('form', { name: 'Зміна події Клавіатурна подія' })
    .getByLabel('Назва');
  await expect(name).toBeFocused();
  await name.fill('Клавіатурна подія 2');
  await admin.keyboard.press('Enter');
  await expect(admin.getByRole('cell', { name: 'Клавіатурна подія 2', exact: true })).toBeVisible();
  await expect(
    admin.getByRole('button', { name: 'Змінити подію Клавіатурна подія 2' }),
  ).toBeFocused();

  // A hall and a show; the state is chosen in the select and saved with its own button.
  await section(admin, 'Зали');
  await admin.getByLabel('Назва').fill('Зал клавіатури');
  await admin.getByRole('button', { name: 'Додати зал' }).press('Enter');
  await expect(admin.getByRole('cell', { name: 'Зал клавіатури', exact: true })).toBeVisible();
  await section(admin, 'Сеанси');
  const form = admin
    .locator('form')
    .filter({ has: admin.getByRole('button', { name: 'Додати сеанс' }) });
  await form.getByLabel('Подія').selectOption({ label: 'Клавіатурна подія 2' });
  await form.getByLabel('Зал').selectOption({ label: 'Зал клавіатури' });
  await form.getByLabel('Дата').fill(date);
  await form.getByLabel('Початок').fill('10:00');
  await form.getByLabel('Кінець').fill('11:00');
  await form.getByRole('button', { name: 'Додати сеанс' }).press('Enter');
  const select = admin.getByLabel(/^Стан сеансу Клавіатурна подія 2/);
  await expect(select).toBeVisible();
  await select.focus();
  await admin.keyboard.press('ArrowDown');
  await admin.keyboard.press('ArrowDown');
  // Nothing is saved by the arrow keys: the save button appears, and the result is announced in the row.
  const save = admin.getByRole('button', { name: /^Зберегти стан сеансу Клавіатурна подія 2/ });
  await expect(save).toBeVisible();
  await save.focus();
  await admin.keyboard.press('Enter');
  await expect(admin.getByText(/змінено на «/)).toBeVisible();
  await expect(select).toBeFocused();

  // The import: the file field and the mode are reached by Tab, the button says why it is off.
  const apply = admin.getByRole('button', { name: 'Імпортувати' });
  await expect(apply).toHaveAttribute('aria-disabled', 'true');
  await expect(apply).toHaveAttribute('aria-describedby', 'culture-apply-hint');
  await admin.locator('input[type="file"]').focus();
  await admin.keyboard.press('Tab');
  await expect(admin.getByLabel('Режим')).toBeFocused();
  await admin.context().close();
});

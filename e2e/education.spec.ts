// Product `education` (ADR 0051, P3.2): the cabinet makes bells, a group and a lesson, imports a timetable from
// .xlsx, binds a screen to the group; the board shows Now/Next, a substitution, and an alert covers it.
// The board is checked in Full HD and 4K in three themes (screenshots in docs/screenshots/education-*.png).
//
// "Now" is the server time of Kyiv: the bell 1 lasts the whole day and the lesson is put on today's weekday, so
// the spec does not depend on the hour it runs at.
//
// Run: LD_LIBRARY_PATH=$HOME/pwlibs/root/usr/lib/x86_64-linux-gnu npx playwright test --project=chromium e2e/education.spec.ts
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';
import writeExcelFile from 'write-excel-file/node';
import { createPrisma } from '../apps/server/src/db.js';
import { seedEducationDemo } from '../apps/server/src/education/demo-seed.js';
import { DEMO_ORG_ID } from '../apps/server/src/seed.js';
import { adminApi, pairingCode, type AdminApi } from './support/admin-api.js';
import { bindScreen } from './support/bind-screen.js';
import { loginGate } from './support/login-gate.js';
import { expectDistinctPictures, expectTheme, setTheme } from './support/theme.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';

const shots = path.resolve(import.meta.dirname, '..', 'docs', 'screenshots');
const adminUrl = () => process.env.E2E_ADMIN_URL!;
const cabinetUrl = () => process.env.E2E_CABINET_URL!;
const playerUrl = () => process.env.E2E_PLAYER_URL!;
const apiUrl = () => process.env.E2E_API_URL!;

const GROUP = '7-Е';
const OTHER = '8-Е';
const ONE = 'Алгебра e2e';
const IMPORTED = 'Хімія e2e';
const SUBST = 'Географія e2e';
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
    // The e2e stack is seeded by the global setup; the organization gets the product `education`.
    await db.entitlement.deleteMany({
      where: { organizationId: DEMO_ORG_ID, productCode: 'education' },
    });
    await db.entitlement.create({
      data: {
        organizationId: DEMO_ORG_ID,
        productCode: 'education',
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
    await db.eduSubstitution.deleteMany({ where });
    await db.eduLesson.deleteMany({ where });
    await db.eduHoliday.deleteMany({ where });
    await db.eduBell.deleteMany({ where });
    await db.eduGroup.deleteMany({ where });
    await db.eduSettings.deleteMany({ where });
    await db.entitlement.deleteMany({ where: { ...where, productCode: 'education' } });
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
    .getByRole('link', { name: 'Освіта' })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'Освіта' })).toBeFocused();
  return page;
}
const section = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Розділи освіти' }).getByRole('button', { name }).click();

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

test('the cabinet builds a timetable and the board shows it', async ({ browser }) => {
  test.setTimeout(300_000);
  const { date, weekday } = kyivToday();
  const admin = await cabinet(browser);

  // Groups.
  await admin.getByLabel('Назва').fill(GROUP);
  await admin.getByRole('button', { name: 'Додати групу' }).click();
  await expect(admin.getByRole('cell', { name: GROUP, exact: true })).toBeVisible();
  await admin.getByLabel('Назва').fill(OTHER);
  await admin.getByRole('button', { name: 'Додати групу' }).click();
  await expect(admin.getByRole('cell', { name: OTHER, exact: true })).toBeVisible();

  // Bells: lesson 1 lasts the whole day.
  await section(admin, 'Дзвінки');
  await admin.getByRole('button', { name: 'Додати дзвінок' }).click();
  await admin.getByLabel('Початок 1').fill('00:00');
  await admin.getByLabel('Кінець 1').fill('23:59');
  await admin.getByRole('button', { name: 'Зберегти дзвінки' }).click();
  await expect(admin.getByRole('status').filter({ hasText: 'Збережено' })).toBeVisible();

  // A lesson by the form.
  await section(admin, 'Розклад');
  const form = admin
    .locator('form')
    .filter({ has: admin.getByRole('button', { name: 'Додати урок' }) });
  await form.getByLabel('Група').selectOption({ label: GROUP });
  await form.getByLabel('День тижня').selectOption(String(weekday));
  await form.getByLabel('Номер уроку').fill('1');
  await form.getByLabel('Предмет').fill(ONE);
  await form.getByLabel('Аудиторія').fill('12');
  await form.getByRole('button', { name: 'Додати урок' }).click();
  await expect(admin.getByRole('cell', { name: ONE, exact: true })).toBeVisible();

  // The import from .xlsx: an error stops everything, a formula-like text is data, never a formula.
  const head = [
    'Група / клас',
    'День тижня',
    'Номер уроку',
    'Предмет',
    'Викладач',
    'Аудиторія',
    'Тиждень',
  ];
  const file = admin.locator('input[type="file"]');
  await file.setInputFiles({
    name: 'bad.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: await xlsx([head, [OTHER, 'Нікада', 2, 'Погано', '', '', '']]),
  });
  await expect(admin.getByRole('alert').filter({ hasText: 'нічого не збережено' })).toBeVisible();
  await expect(admin.getByRole('button', { name: 'Імпортувати' })).toBeDisabled();
  await file.setInputFiles({
    name: 'ok.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: await xlsx([
      head,
      [OTHER, weekday, 1, IMPORTED, FORMULA, '5', 'Щотижня'],
      [GROUP, weekday, 2, SUBST, '', '7', 'Щотижня'],
    ]),
  });
  await expect(admin.getByText(/Файл перевірено: 2 уроків/)).toBeVisible();
  await admin.getByLabel('Режим').selectOption('add');
  await admin.getByRole('button', { name: 'Імпортувати' }).click();
  await expect(admin.getByRole('cell', { name: IMPORTED, exact: true })).toBeVisible();
  // The formula-like teacher is kept as text.
  await expect(admin.getByRole('cell', { name: FORMULA, exact: true })).toBeVisible();

  // Pair a screen and bind it to the group from the cabinet.
  const board = await (await browser.newContext({ locale: 'uk-UA' })).newPage();
  await board.goto(playerUrl());
  const code = await pairingCode(board);
  screens.push(await api.pair(code, 'Школа e2e', null));
  await bindScreen(admin, 'Школа e2e', 'Розклад занять (освіта)', GROUP, 'Освіта');

  // The board: Now is the lesson 1 of the group, Next is lesson 2 (no bell: "no time" is kept honest).
  await expect(board.getByTestId('edu-group-view')).toBeVisible({ timeout: 30_000 });
  await expect(board.getByTestId('edu-now')).toContainText(ONE);
  await expect(board.getByTestId('edu-list')).toContainText(SUBST);
  await expect(board.getByTestId('edu-list')).not.toContainText(IMPORTED);

  // A substitution from the cabinet reaches the board.
  await section(admin, 'Заміни');
  const sub = admin
    .locator('form')
    .filter({ has: admin.getByRole('button', { name: 'Зберегти заміну' }) });
  await sub.getByLabel('Група').selectOption({ label: GROUP });
  await sub.getByLabel('Дата').fill(date);
  await sub.getByLabel('Номер уроку').fill('1');
  await sub.getByLabel('Предмет').fill('Заміна e2e');
  await sub.getByRole('button', { name: 'Зберегти заміну' }).click();
  await expect(admin.getByRole('cell', { name: 'Заміна e2e', exact: true })).toBeVisible();
  await expect(board.getByTestId('edu-now')).toContainText('Заміна e2e', { timeout: 15_000 });

  // An alert covers the timetable, and goes away after the all-clear.
  await api.ctx.post('/api/settings/alerts/test', { data: { mode: 'red' } });
  await expect(board.locator('.alert-screen')).toBeVisible({ timeout: 15_000 });
  await expect(board.getByTestId('edu-group-view')).toHaveCount(0);
  await board.screenshot({ path: path.join(shots, 'education-board-alert.png') });
  await api.ctx.post('/api/settings/alerts/test', { data: { mode: 'off' } });

  // Both languages come round (rotation uk/en); the all-clear notice lasts 60 s first.
  expect(
    (
      await api.ctx.put('/api/settings/lang-rotation', {
        data: { langs: ['uk', 'en'], seconds: 10 },
      })
    ).status(),
  ).toBe(200);
  await expect(board.getByTestId('edu-now').getByRole('heading')).toHaveText('Now', {
    timeout: 120_000,
  });

  await admin.context().close();
  await board.context().close();
});

test('the board in three themes at Full HD and 4K, and the cabinet at 360 and 1280', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  // Independent of the first test: a demo school (a no-op when the first test left its groups).
  await withDb((db) => seedEducationDemo(db, DEMO_ORG_ID));
  const board = await (await browser.newContext({ locale: 'uk-UA' })).newPage();
  await board.goto(playerUrl());
  const code = await pairingCode(board);
  screens.push(await api.pair(code, 'Школа теми', null));
  const list = (await (await api.ctx.get('/api/screens')).json()) as {
    items: { id: string; name: string }[];
  };
  const mine = list.items.find((s) => s.name === 'Школа теми')!;
  expect(
    (
      await api.ctx.patch(`/api/screens/${mine.id}`, {
        data: { template: 'education', eduGroupId: null },
      })
    ).status(),
  ).toBe(200);
  await withDb((db) =>
    db.settings.updateMany({
      where: { organizationId: DEMO_ORG_ID },
      data: { langRotation: { langs: ['uk'], seconds: 15 } },
    }),
  );
  await expect(board.getByTestId('edu-all')).toBeVisible({ timeout: 30_000 });

  // A group with a long subject and room, bound to a second screen: the day list must not cut or wrap.
  const LONG =
    'Інтегрований курс «Захист України» з основами домедичної допомоги та цивільного захисту';
  const longGroup = await withDb(async (db) => {
    const g = await db.eduGroup.create({
      data: { organizationId: DEMO_ORG_ID, name: '11-Д', sortOrder: 99 },
    });
    await db.eduLesson.createMany({
      data: [1, 2, 3, 4, 5, 6, 7].flatMap((weekday) =>
        [1, 2, 3, 4].map((n) => ({
          organizationId: DEMO_ORG_ID,
          groupId: g.id,
          weekday,
          lessonNumber: n,
          subject: n === 2 ? LONG : `Урок ${n}`,
          teacher: 'Христофоровська-Ґжицька Олександра-Вікторія',
          room: n === 2 ? '12б-довга' : String(10 + n),
        })),
      ),
    });
    return g.id;
  });
  const groupBoard = await (await browser.newContext({ locale: 'uk-UA' })).newPage();
  await groupBoard.goto(playerUrl());
  const code2 = await pairingCode(groupBoard);
  const groupScreen = await api.pair(code2, 'Школа група', null);
  screens.push(groupScreen);
  expect(
    (
      await api.ctx.patch(`/api/screens/${groupScreen}`, {
        data: { template: 'education', eduGroupId: longGroup },
      })
    ).status(),
  ).toBe(200);
  await expect(groupBoard.getByTestId('edu-group-view')).toBeVisible({ timeout: 30_000 });

  const pictures = new Map<string, string[]>();
  for (const theme of ['blue', 'green', 'contrast'] as const) {
    await setTheme(api, theme);
    for (const [w, h, name] of [
      [1920, 1080, 'fullhd'],
      [3840, 2160, '4k'],
    ] as const) {
      for (const [page, view, file] of [
        [board, 'edu-all', 'board'],
        [groupBoard, 'edu-group-view', 'group'],
      ] as const) {
        await page.setViewportSize({ width: w, height: h });
        await page.reload();
        await expect(page.getByTestId(view)).toBeVisible({ timeout: 30_000 });
        await expectTheme(page, theme);
        // No text is cut: nothing in the board scrolls inside itself, no list row overflows.
        const clipped = await page.evaluate(() => [
          ...[...document.querySelectorAll('.edu-body *:not(.sr-only)')]
            .filter(
              (el) =>
                el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow === 'hidden',
            )
            .map((el) => `${el.tagName}.${el.className}`),
          ...[...document.querySelectorAll('.edu-li')]
            .filter((li) => li.scrollWidth > li.clientWidth + 1)
            .map(() => 'li.edu-li'),
          // The last visible row of the day list ends above the edge of its area: a row is on the page whole or not at all.
          ...[...document.querySelectorAll('[data-testid="edu-list"]')].flatMap((list) => {
            const rows = list.querySelectorAll('.edu-li');
            const last = rows[rows.length - 1]?.getBoundingClientRect();
            const area = list.closest('.sector-area')?.getBoundingClientRect();
            return last && area && last.bottom > area.bottom + 1 ? ['last list row is cut'] : [];
          }),
        ]);
        expect(clipped, `${theme} ${name} ${file}`).toEqual([]);
        const shotPath = path.join(shots, `education-${file}-${theme}-${name}.png`);
        await page.screenshot({
          path: shotPath,
        });
        pictures.set(`${file}-${name}`, [...(pictures.get(`${file}-${name}`) ?? []), shotPath]);
      }
    }
  }
  for (const [what, files] of pictures) expectDistinctPictures(files, what);
  await setTheme(api, 'blue');
  await groupBoard.context().close();

  const admin = await cabinet(browser);
  const sections = [
    'Групи',
    'Дзвінки',
    'Розклад',
    'Заміни',
    'Вихідні',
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
    await section(admin, 'Групи');
    if (w !== 768) {
      await admin.screenshot({
        path: path.join(shots, `education-cabinet-${w}.png`),
        fullPage: true,
      });
    }
  }
  // Keyboard: the sections are buttons in the tab order.
  await admin
    .getByRole('navigation', { name: 'Розділи освіти' })
    .getByRole('button')
    .first()
    .focus();
  await admin.keyboard.press('Tab');
  await expect(
    admin.getByRole('navigation', { name: 'Розділи освіти' }).getByRole('button').nth(1),
  ).toBeFocused();
  await admin.keyboard.press('Enter');
  await expect(admin.getByRole('heading', { level: 2, name: 'Розклад дзвінків' })).toBeVisible();
  await admin.context().close();
  await board.context().close();
});

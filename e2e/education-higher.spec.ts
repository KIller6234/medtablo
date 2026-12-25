// Product `education`, the university mode (ADR 0056, P3.3/P3.4): a day grid of pairs by corpus, a pair that takes
// two bells, an "all corpuses" screen, the kind of institution in the cabinet. The board is checked in Full HD and
// 4K in three themes, and in large letters (x1.25); nothing may be cut; the live pair is a word, not a colour.
//
// "Now" is the server time of Kyiv: bell 1 lasts the first half of the day, bell 2 the second, and the pair of the
// spec takes both, so the spec does not depend on the hour it runs at.
//
// Run: LD_LIBRARY_PATH=$HOME/pwlibs/root/usr/lib/x86_64-linux-gnu npx playwright test --project=chromium e2e/education-higher.spec.ts
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { seedEducationDemo } from '../apps/server/src/education/demo-seed.js';
import { DEMO_ORG_ID } from '../apps/server/src/seed.js';
import { adminApi, pairingCode, type AdminApi } from './support/admin-api.js';
import { loginGate } from './support/login-gate.js';
import { expectDistinctPictures, expectTheme } from './support/theme.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';

const shots = path.resolve(import.meta.dirname, '..', 'docs', 'screenshots');
const cabinetUrl = () => process.env.E2E_CABINET_URL!;
const playerUrl = () => process.env.E2E_PLAYER_URL!;
const apiUrl = () => process.env.E2E_API_URL!;
const adminUrl = () => process.env.E2E_ADMIN_URL!;

const GROUP = 'ЕТ-1 e2e';
const PAIR = 'Пара e2e';

const withDb = async <T>(work: (db: ReturnType<typeof createPrisma>) => Promise<T>): Promise<T> => {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    return await work(db);
  } finally {
    await db.$disconnect();
  }
};

function kyivWeekday(): number {
  const day = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Kyiv',
    weekday: 'short',
  }).format(new Date());
  return ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(day) + 1;
}

const setRotation = (langs: string[]) =>
  withDb((db) =>
    db.settings.updateMany({
      where: { organizationId: DEMO_ORG_ID },
      data: { langRotation: { langs, seconds: 15 } },
    }),
  );

let api: AdminApi;
const screens: string[] = [];
let keptBranches: string[] = [];

test.beforeAll(async () => {
  await withDb(async (db) => {
    keptBranches = (await db.branch.findMany({ where: { organizationId: DEMO_ORG_ID } })).map(
      (b) => b.id,
    );
    await db.entitlement.deleteMany({
      where: { organizationId: DEMO_ORG_ID, productCode: 'education' },
    });
    await db.entitlement.create({
      data: {
        organizationId: DEMO_ORG_ID,
        productCode: 'education',
        limits: { screens: 10, branches: 2, users: 10 },
        startsAt: new Date('2026-01-01T00:00:00Z'),
        endsAt: new Date('2100-01-01T00:00:00Z'),
        status: 'active',
        createdBy: 'e2e',
      },
    });
    await seedEducationDemo(db, DEMO_ORG_ID, new Date(), 'higher');
  });
  api = await adminApi(apiUrl(), adminUrl());
  // The first corpus: two bells that cover the day, a group and a pair that takes both bells of today.
  expect(
    (
      await api.ctx.put('/api/education/bells', {
        data: {
          bells: [
            { number: 1, startTime: '00:00', endTime: '11:59' },
            { number: 2, startTime: '12:00', endTime: '23:59' },
          ],
        },
      })
    ).status(),
  ).toBe(200);
  const group = await api.ctx.post('/api/education/groups', { data: { name: GROUP } });
  expect(group.status()).toBe(201);
  const groupId = ((await group.json()) as { id: string }).id;
  const lesson = await api.ctx.post('/api/education/lessons', {
    data: {
      groupId,
      weekday: kyivWeekday(),
      lessonNumber: 1,
      span: 2,
      subject: PAIR,
      teacher: 'Мельник',
      room: 'А-101',
      week: 'all',
    },
  });
  expect(lesson.status()).toBe(201);
});

test.afterAll(async () => {
  for (const id of screens) await api.ctx.delete(`/api/screens/${id}`).catch(() => undefined);
  await api.ctx.put('/api/appearance', { data: { theme: 'blue', largeText: false } });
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
    await db.branch.deleteMany({ where: { ...where, id: { notIn: keptBranches } } });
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

test('a pair cannot overlap, and the kind of institution is the admin choice', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  // A pair that starts on the second bell of the same group and day crosses the pair of bells 1-2.
  const groups = (await (await api.ctx.get('/api/education/overview')).json()) as {
    groups: { id: string; name: string }[];
    settings: { mode: string };
  };
  expect(groups.settings.mode).toBe('higher');
  const mine = groups.groups.find((g) => g.name === GROUP)!;
  const clash = await api.ctx.post('/api/education/lessons', {
    data: {
      groupId: mine.id,
      weekday: kyivWeekday(),
      lessonNumber: 2,
      subject: 'Накладка',
      week: 'all',
    },
  });
  expect(clash.status()).toBe(409);
  expect(((await clash.json()) as { error: { code: string } }).error.code).toBe('lesson_overlap');
  // A pair out of the bell table is refused as invalid input.
  const far = await api.ctx.post('/api/education/lessons', {
    data: {
      groupId: mine.id,
      weekday: 1,
      lessonNumber: 14,
      span: 2,
      subject: 'Задалеко',
      week: 'all',
    },
  });
  expect(far.status()).toBe(400);

  const admin = await cabinet(browser);
  await section(admin, 'Параметри');
  await expect(admin.getByLabel('Оберіть тип')).toHaveValue('higher');
  // A change asks first; cancelling keeps everything.
  await admin.getByLabel('Оберіть тип').selectOption('school');
  await admin.getByRole('button', { name: 'Змінити тип закладу' }).click();
  const dialog = admin.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Скасувати' }).click();
  await expect(admin.getByRole('alertdialog')).toHaveCount(0);
  expect(
    (
      (await (await api.ctx.get('/api/education/overview')).json()) as {
        settings: { mode: string };
      }
    ).settings.mode,
  ).toBe('higher');

  // The form of a pair has the span and the words of a university.
  await section(admin, 'Розклад');
  await expect(admin.getByLabel('Пар (дзвінків)')).toBeVisible();
  await expect(admin.getByRole('button', { name: 'Додати пару' })).toBeVisible();
  await expect(admin.getByRole('cell', { name: PAIR, exact: true })).toBeVisible();

  for (const w of [360, 1280]) {
    await admin.setViewportSize({ width: w, height: 1400 });
    for (const name of ['Розклад', 'Параметри']) {
      await section(admin, name);
      await expect(admin.getByRole('heading', { level: 2 }).first()).toBeVisible();
      const wide = await admin.evaluate(() =>
        document.documentElement.scrollWidth > document.documentElement.clientWidth ? 1 : 0,
      );
      expect(wide, `cabinet ${name} ${w}`).toBe(0);
      const axe = await new AxeBuilder({ page: admin }).analyze();
      expect(
        axe.violations
          .filter((v) => v.impact === 'serious' || v.impact === 'critical')
          .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
        `axe cabinet ${name} ${w}`,
      ).toEqual([]);
    }
    await section(admin, 'Розклад');
    await admin.screenshot({
      path: path.join(shots, `education-higher-cabinet-${w}.png`),
      // The demo timetable has hundreds of pairs: a full-page picture of it is tens of thousands of pixels.
      fullPage: false,
    });
  }
  await admin.context().close();
});

test('the all-corpuses board: grid by corpus, the live pair as a word, themes, 4K and large letters', async ({
  browser,
}) => {
  test.setTimeout(420_000);
  const board = await (await browser.newContext({ locale: 'uk-UA' })).newPage();
  await board.goto(playerUrl());
  const code = await pairingCode(board);
  const id = await api.pair(code, 'ВНЗ e2e', null);
  screens.push(id);
  // "All groups" of one corpus is not "all corpuses": the flag is its own choice.
  expect(
    (
      await api.ctx.patch(`/api/screens/${id}`, {
        data: { template: 'education', eduGroupId: null, eduAllBranches: true },
      })
    ).status(),
  ).toBe(200);
  await expect(board.getByTestId('edu-grid')).toBeVisible({ timeout: 30_000 });
  await expect(board.locator('th.edu-corp').first()).toContainText('Корпус:');
  // The live pair is named by a word, and the screen reader reads it as the current one.
  const live = board.getByTestId('edu-grid').locator('[aria-current="true"]');
  await expect(live.first()).toBeVisible();
  await expect(live.first()).toContainText('Зараз');
  await expect(live.first()).toContainText('00:00–23:59');

  const pictures = new Map<string, string[]>();
  for (const theme of ['blue', 'green', 'contrast'] as const) {
    for (const large of [false, true]) {
      await api.ctx.put('/api/appearance', { data: { theme, largeText: large } });
      for (const [w, h, name] of [
        [1920, 1080, 'fullhd'],
        [3840, 2160, '4k'],
      ] as const) {
        if (large && name === '4k') continue;
        await board.setViewportSize({ width: w, height: h });
        await board.reload();
        await expect(board.getByTestId('edu-grid')).toBeVisible({ timeout: 30_000 });
        await expectTheme(board, theme);
        // Nothing is cut: no cell scrolls inside itself, the table does not outgrow the screen.
        const clipped = await board.evaluate(() => {
          const out = [...document.querySelectorAll('.edu-body *:not(.sr-only)')]
            .filter(
              (el) =>
                el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow === 'hidden',
            )
            .map((el) => `${el.tagName}.${el.className}`);
          const table = document.querySelector('[data-testid="edu-grid"]')!.getBoundingClientRect();
          if (table.right > window.innerWidth + 1 || table.bottom > window.innerHeight + 1)
            out.push('grid outgrows the screen');
          return out;
        });
        expect(clipped, `${theme} ${name} ${large ? 'x1.25' : ''}`).toEqual([]);
        const file = path.join(
          shots,
          `education-higher-grid-${theme}-${name}${large ? '-x125' : ''}.png`,
        );
        await board.screenshot({ path: file });
        const key = `${name}${large ? '-x125' : ''}`;
        pictures.set(key, [...(pictures.get(key) ?? []), file]);
      }
    }
  }
  for (const [what, files] of pictures) expectDistinctPictures(files, what);
  await api.ctx.put('/api/appearance', { data: { theme: 'blue', largeText: false } });
  // The English board: names of lecturers are transliterated (Resolution No. 55), the words are English.
  await setRotation(['en']);
  try {
    await board.setViewportSize({ width: 1920, height: 1080 });
    await board.reload();
    await expect(board.getByTestId('edu-grid')).toBeVisible({ timeout: 30_000 });
    await expect(board.getByTestId('edu-grid')).toContainText('Tkachenko');
    await expect(board.getByTestId('edu-grid')).not.toContainText('Ткаченко');
    await board.screenshot({ path: path.join(shots, 'education-higher-en-fullhd.png') });
  } finally {
    await setRotation(['uk', 'en']);
  }
  await board.context().close();
});

test('a group screen of a university lists its pairs like a school day', async ({ browser }) => {
  test.setTimeout(120_000);
  const groups = (await (await api.ctx.get('/api/education/overview')).json()) as {
    groups: { id: string; name: string }[];
  };
  const mine = groups.groups.find((g) => g.name === GROUP)!;
  const board = await (await browser.newContext({ locale: 'uk-UA' })).newPage();
  await board.goto(playerUrl());
  const code = await pairingCode(board);
  const id = await api.pair(code, 'ВНЗ група e2e', null);
  screens.push(id);
  expect(
    (
      await api.ctx.patch(`/api/screens/${id}`, {
        data: { template: 'education', eduGroupId: mine.id },
      })
    ).status(),
  ).toBe(200);
  await expect(board.getByTestId('edu-group-view')).toBeVisible({ timeout: 30_000 });
  await expect(board.getByTestId('edu-now')).toContainText(PAIR);
  // A pair of two bells starts with the first bell and ends with the last one.
  await expect(board.getByTestId('edu-now')).toContainText('00:00–23:59');
  await board.context().close();
});

test('eight bells and long names: nothing is cut, long words break inside their cell', async ({
  browser,
}) => {
  test.setTimeout(420_000);
  const bells = Array.from({ length: 8 }, (_, i) => ({
    number: i + 1,
    startTime: `${String(8 + i).padStart(2, '0')}:00`,
    endTime: `${String(8 + i).padStart(2, '0')}:45`,
  }));
  expect((await api.ctx.put('/api/education/bells', { data: { bells } })).status()).toBe(200);
  const LONG = 'Електромагнетизм';
  const g = await api.ctx.post('/api/education/groups', {
    data: { name: 'Довгоназвана-група-ПМ-31' },
  });
  const groupId = ((await g.json()) as { id: string }).id;
  for (const n of [1, 3, 5, 7, 8]) {
    const r = await api.ctx.post('/api/education/lessons', {
      data: {
        groupId,
        weekday: kyivWeekday(),
        lessonNumber: n,
        span: 1,
        subject: `${LONG} ${n}`,
        teacher: 'Христофоровська-Ґжицька О. В.',
        room: 'А-довга-12б',
        week: 'all',
      },
    });
    expect(r.status()).toBe(201);
  }
  const board = await (await browser.newContext({ locale: 'uk-UA' })).newPage();
  await board.goto(playerUrl());
  const id = await api.pair(await pairingCode(board), 'ВНЗ 8 дзвінків', null);
  screens.push(id);
  expect(
    (
      await api.ctx.patch(`/api/screens/${id}`, {
        data: { template: 'education', eduGroupId: null, eduAllBranches: true },
      })
    ).status(),
  ).toBe(200);
  for (const [w, h] of [
    [1920, 1080],
    [3840, 2160],
  ] as const) {
    await board.setViewportSize({ width: w, height: h });
    await board.reload();
    await expect(board.getByTestId('edu-grid')).toBeVisible({ timeout: 30_000 });
    // Eight bells and a 16-letter word: the bells come in parts, so no word is broken into three pieces.
    const heads = await board.locator('[data-testid="edu-grid"] thead th.edu-gcol').count();
    expect(heads, `${w}: bells on a page`).toBeLessThan(8);
    expect(heads).toBeGreaterThanOrEqual(4);
    await expect(board.locator('.pager').first()).toBeVisible();
    const pager = (await board.locator('.pager').first().textContent()) ?? '';
    // "Сторінка 1 з 3" or "Page 1 of 3": the board rotates the languages of the clinic, whichever shows now.
    const pages = Number(/(?:з|of) (\d+)/.exec(pager)?.[1] ?? 0);
    expect(pager, `${w}: pager text`).not.toBe('');
    expect(pages, `${w}: pager`).toBeGreaterThan(1);
    // The pages turn: look at every one of them.
    for (let p = 0; p < Math.min(pages, 4); p++) {
      const bad = await board.evaluate(() => {
        const out: string[] = [];
        const table = document.querySelector('[data-testid="edu-grid"]')!.getBoundingClientRect();
        const strip = document.querySelector('.strip')?.getBoundingClientRect();
        if (table.right > window.innerWidth + 1) out.push('wider than the screen');
        const rowsEnd = [...document.querySelectorAll('[data-testid="edu-grid"] tbody tr')]
          .map((r) => r.getBoundingClientRect().bottom)
          .reduce((a, b) => Math.max(a, b), 0);
        if (strip && rowsEnd > strip.top + 1) out.push('rows reach under the strip');
        for (const el of document.querySelectorAll('[data-testid="edu-grid"] td')) {
          if (el.scrollWidth > el.clientWidth + 1)
            out.push(`cell cut: ${el.textContent?.slice(0, 20)}`);
        }
        return out;
      });
      expect(bad, `${w} page ${p}`).toEqual([]);
      if (p < 2) {
        await board.screenshot({
          path: path.join(
            shots,
            `education-higher-bells-${w === 1920 ? 'fullhd' : '4k'}-p${p + 1}.png`,
          ),
        });
      }
      await board.waitForTimeout(11_000);
    }
  }
  await board.context().close();
});

// The board constructor of the common tab "Екрани" (ADR 0055): one screen goes medical -> sport -> transport -> medical
// from its edit panel and the board follows within 5 seconds; the preview opens a demo board in a new tab and writes
// nothing; a template without access can be previewed but not saved; a closed product keeps its template read-only.
// Screenshots: docs/screenshots/screen-template-*.png (the panel at 1280 and 360, the preview in three themes).
//
// Run: LD_LIBRARY_PATH=$HOME/pwlibs/root/usr/lib/x86_64-linux-gnu npx playwright test --project=chromium e2e/screen-template.spec.ts
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page, type Request } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { DEMO_ORG_ID } from '../apps/server/src/seed.js';
import { adminApi, pairingCode, type AdminApi } from './support/admin-api.js';
import { bindScreen } from './support/bind-screen.js';
import { loginGate } from './support/login-gate.js';
import { createSecondOrg, ORG2_LOGIN, ORG2_PASSWORD } from './support/second-org.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';
import { expectDistinctPictures, expectTheme, type BoardTheme } from './support/theme.js';

const shots = path.resolve(import.meta.dirname, '..', 'docs', 'screenshots');
const adminUrl = () => process.env.E2E_ADMIN_URL!;
const cabinetUrl = () => process.env.E2E_CABINET_URL!;
const playerUrl = () => process.env.E2E_PLAYER_URL!;
const apiUrl = () => process.env.E2E_API_URL!;

const POOL = 'Басейн e2e-tpl';
const STOP = 'Вокзал e2e-tpl';
const SCREEN = 'Екран конструктора e2e';
const DOCTOR = 'Лікар конструктора e2e';
const RUN = Date.now().toString(36);

const withDb = async <T>(work: (db: ReturnType<typeof createPrisma>) => Promise<T>): Promise<T> => {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    return await work(db);
  } finally {
    await db.$disconnect();
  }
};

let api: AdminApi;
const screens: string[] = [];

test.beforeAll(async () => {
  await withDb(async (db) => {
    for (const productCode of ['sport', 'transport']) {
      await db.entitlement.deleteMany({ where: { organizationId: DEMO_ORG_ID, productCode } });
      await db.entitlement.create({
        data: {
          organizationId: DEMO_ORG_ID,
          productCode,
          limits: { screens: 10, branches: 1, users: 10 },
          startsAt: new Date('2026-01-01T00:00:00Z'),
          endsAt: new Date('2100-01-01T00:00:00Z'),
          status: 'active',
          createdBy: 'e2e',
        },
      });
    }
    await db.sportVenue.create({ data: { organizationId: DEMO_ORG_ID, name: POOL } });
    await db.transportStop.create({ data: { organizationId: DEMO_ORG_ID, name: STOP } });
  });
  api = await adminApi(apiUrl(), adminUrl());
  // The medical board shows a table only when there is a doctor.
  await api.createDoctor({
    floorId: await api.floorId(1),
    name: DOCTOR,
    cabinet: '7',
  });
});

test.afterAll(async () => {
  for (const id of screens) await api.ctx.delete(`/api/screens/${id}`).catch(() => undefined);
  await api.dispose();
  await withDb(async (db) => {
    const where = { organizationId: DEMO_ORG_ID };
    await db.screen.deleteMany({ where: { ...where, name: { startsWith: SCREEN } } });
    await db.doctor.deleteMany({ where: { ...where, name: DOCTOR } });
    await db.sportVenue.deleteMany({ where: { ...where, name: POOL } });
    await db.transportStop.deleteMany({ where: { ...where, name: STOP } });
    await db.entitlement.deleteMany({
      where: { ...where, productCode: { in: ['sport', 'transport'] } },
    });
  });
});

async function cabinet(browser: Browser, width = 1280): Promise<Page> {
  const context = await browser.newContext({ locale: 'uk-UA', viewport: { width, height: 900 } });
  const page = await context.newPage();
  await page.goto(cabinetUrl());
  await page.getByLabel('Логін').fill(ADMIN_LOGIN);
  await page.getByLabel('Пароль').fill(ADMIN_PASSWORD);
  await loginGate();
  await page.getByRole('button', { name: 'Увійти' }).click();
  await page
    .getByRole('navigation', { name: 'Розділи' })
    .getByRole('link', { name: 'Екрани' })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'Екрани' })).toBeFocused();
  return page;
}

async function pairedBoard(browser: Browser, name: string): Promise<Page> {
  const board = await (await browser.newContext({ locale: 'uk-UA' })).newPage();
  await board.goto(playerUrl());
  const code = await pairingCode(board);
  screens.push(await api.pair(code, name, null));
  return board;
}

const schedule = (board: Page) => board.locator('table.sched:not(.measure)').first();

test('a screen goes medical -> sport -> transport -> medical and the board follows within 5 seconds', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const board = await pairedBoard(browser, SCREEN);
  await expect(schedule(board)).toBeVisible({ timeout: 30_000 });
  const admin = await cabinet(browser);

  await bindScreen(admin, SCREEN, 'Тренування (спорт)', POOL, null);
  await expect(board.getByTestId('sport-venue-view')).toBeVisible({ timeout: 5_000 });
  await expect(board.getByTestId('transport-view')).toHaveCount(0);

  await bindScreen(admin, SCREEN, 'Відправлення (транспорт)', null, null);
  await expect(board.getByTestId('transport-view')).toBeVisible({ timeout: 5_000 });
  await expect(board.getByTestId('sport-venue-view')).toHaveCount(0);

  // The table says what each screen shows; the target of the old template is gone with it.
  await expect(admin.getByRole('row', { name: new RegExp(SCREEN) })).toContainText(
    'Відправлення (транспорт)',
  );
  await bindScreen(admin, SCREEN, 'Лікарі (МедТабло)', null, null);
  await expect(schedule(board)).toBeVisible({ timeout: 5_000 });
  await expect(board.getByTestId('transport-view')).toHaveCount(0);
  const row = await withDb((db) =>
    db.screen.findFirstOrThrow({
      where: { organizationId: DEMO_ORG_ID, name: SCREEN },
      select: { template: true, sportVenueId: true, transportStopId: true },
    }),
  );
  expect(row).toEqual({ template: 'medical', sportVenueId: null, transportStopId: null });

  await admin.context().close();
  await board.context().close();
});

test('the panel: keyboard only, no sideways scroll at 360, screenshots, axe', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const board = await pairedBoard(browser, `${SCREEN} 2`);
  await expect(schedule(board)).toBeVisible({ timeout: 30_000 });
  const admin = await cabinet(browser);
  const name = `${SCREEN} 2`;
  await admin.getByRole('button', { name: `Перенести: ${name}` }).click();
  const panel = admin.getByRole('group', { name: `Редагування екрана ${name}` });
  const template = panel.getByLabel(`Шаблон табло екрана ${name}`);

  // The focus starts at the name; the template is two Tabs away (name, floor, template).
  await expect(panel.getByRole('textbox')).toBeFocused();
  await admin.keyboard.press('Tab');
  await admin.keyboard.press('Tab');
  await expect(template).toBeFocused();
  // Open products come first in the list: medical, sport, transport.
  await admin.keyboard.press('ArrowDown');
  await expect(template).toHaveValue('sport');
  const target = panel.getByLabel(new RegExp(`^Зал екрана ${name}$`));
  await expect(target).toBeEnabled();
  // Save says "not yet" until the target is chosen.
  await expect(panel.getByRole('button', { name: 'Зберегти' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await admin.keyboard.press('Tab');
  await expect(target).toBeFocused();
  for (let i = 0; i < 6 && (await target.locator('option:checked').textContent()) !== POOL; i++) {
    await admin.keyboard.press('ArrowDown');
  }
  await expect(target.locator('option:checked')).toHaveText(POOL);
  await expect(panel.getByRole('button', { name: 'Зберегти' })).not.toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await admin.screenshot({ path: path.join(shots, 'screen-template-panel-1280.png') });

  // Axe on the open panel, and the layout at 360.
  for (const width of [1280, 360]) {
    await admin.setViewportSize({ width, height: 900 });
    const serious = (await new AxeBuilder({ page: admin }).analyze()).violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);
    expect(serious, `axe at ${width}`).toEqual([]);
    const wide = await admin.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(wide, `sideways scroll at ${width}`).toBe(false);
  }
  await admin.screenshot({
    path: path.join(shots, 'screen-template-panel-360.png'),
    fullPage: true,
  });
  await admin.setViewportSize({ width: 1280, height: 900 });

  // Tab on to Save and press it: the board follows.
  const save = panel.getByRole('button', { name: 'Зберегти' });
  for (let i = 0; i < 8 && !(await save.evaluate((el) => el === document.activeElement)); i++) {
    await admin.keyboard.press('Tab');
  }
  await expect(save).toBeFocused();
  await admin.keyboard.press('Enter');
  await expect(admin.getByText(`Екран «${name}» збережено`).first()).toBeVisible();
  await expect(board.getByTestId('sport-venue-view')).toBeVisible({ timeout: 5_000 });
  // The focus goes back to the button that opened the panel.
  await expect(admin.getByRole('button', { name: `Перенести: ${name}` })).toBeFocused();
  await admin.context().close();
  await board.context().close();
});

function safePage(r: Request): Page | null {
  try {
    return r.frame().page();
  } catch {
    return null;
  }
}

test('the preview opens a demo board in a new tab and writes nothing', async ({ browser }) => {
  test.setTimeout(180_000);
  const admin = await cabinet(browser);
  const before = await withDb(async (db) => ({
    screens: await db.screen.count({ where: { organizationId: DEMO_ORG_ID } }),
    audit: await db.auditLog.count({ where: { organizationId: DEMO_ORG_ID } }),
  }));
  const name = `${SCREEN} 2`;
  await admin.getByRole('button', { name: `Перенести: ${name}` }).click();
  const panel = admin.getByRole('group', { name: `Редагування екрана ${name}` });

  const cases = [
    ['medical', 'Лікарі (МедТабло)', 'table.sched:not(.measure)'],
    ['sport', 'Тренування (спорт)', '[data-testid="sport-all"]'],
    // The clinic has no access to culture and education: the preview is still allowed (demo data, it sells).
    ['culture', 'Афіша (культура)', '[data-testid="culture-view"]'],
    ['education', 'Розклад занять (освіта)', '[data-testid="edu-all"]'],
  ] as const;
  for (const [value, label, board] of cases) {
    await panel.getByLabel(`Шаблон табло екрана ${name}`).selectOption(value);
    // Listen on the whole context BEFORE the click: the first requests of the new tab are not lost.
    const requests: string[] = [];
    const record = (r: Request) => {
      // The first request of the new tab is issued before its frame exists: that one is the tab's, not the cabinet's.
      const page = r.isNavigationRequest() ? safePage(r) : r.frame().page();
      if (page !== admin) requests.push(new URL(r.url()).pathname);
    };
    admin.context().on('request', record);
    const [popup] = await Promise.all([
      admin.context().waitForEvent('page'),
      panel.getByRole('link', { name: 'Переглянути шаблон' }).click(),
    ]);
    // The demo rotation (uk, en) is on: either language of the banner is right; the title is always Ukrainian.
    await expect(popup.locator('.preview-banner')).toHaveText(
      /ПЕРЕГЛЯД — демо-дані, не ваш розклад|PREVIEW — demo data, not your schedule/,
    );
    await expect(popup).toHaveTitle(`ПЕРЕГЛЯД: ${label} — МедТабло`);
    await expect(popup.locator(board).first()).toBeVisible({ timeout: 15_000 });
    expect(popup.url()).toContain('preview=');
    // No token, no socket, no heartbeat, no cache: nothing of a screen is started.
    admin.context().off('request', record);
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.filter((p) => p.startsWith('/api') || p.startsWith('/ws'))).toEqual([]);
    const stored = await popup.evaluate(async () => ({
      local: localStorage.length,
      session: sessionStorage.length,
      dbs: (await indexedDB.databases()).length,
      workers: (await navigator.serviceWorker.getRegistrations()).length,
    }));
    expect(stored).toEqual({ local: 0, session: 0, dbs: 0, workers: 0 });
    // The opener is not reachable from the new tab (noopener).
    expect(await popup.evaluate(() => window.opener)).toBeNull();
    await popup.close();
  }
  const after = await withDb(async (db) => ({
    screens: await db.screen.count({ where: { organizationId: DEMO_ORG_ID } }),
    audit: await db.auditLog.count({ where: { organizationId: DEMO_ORG_ID } }),
  }));
  expect(after).toEqual(before);
  // Nothing was changed in the panel either: Cancel closes it without a write.
  await panel.getByRole('button', { name: 'Скасувати' }).click();
  await expect(admin.getByRole('row', { name: new RegExp(name) })).toContainText(
    'Тренування (спорт)',
  );
  await admin.context().close();
});

test('the preview of every template in three themes (three different pictures each)', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const context = await browser.newContext({
    locale: 'uk-UA',
    viewport: { width: 1920, height: 1080 },
  });
  const page = await context.newPage();
  for (const tpl of ['medical', 'education', 'sport', 'culture', 'transport'] as const) {
    const files: string[] = [];
    for (const theme of ['blue', 'green', 'contrast'] as const satisfies readonly BoardTheme[]) {
      await page.goto(`${playerUrl()}/?preview=${tpl}&theme=${theme}&lang=uk`);
      await expectTheme(page, theme);
      await expect(page.locator('.preview-banner')).toHaveText(
        'ПЕРЕГЛЯД — демо-дані, не ваш розклад',
      );
      await expect(page.locator('.boot')).toHaveCount(0, { timeout: 15_000 });
      const file = path.join(shots, `screen-template-${tpl}-${theme}.png`);
      await page.screenshot({ path: file });
      files.push(file);
    }
    expectDistinctPictures(files, `preview ${tpl}`);
  }
  // An unknown template is not a preview: the normal board starts (the pairing code).
  await page.goto(`${playerUrl()}/?preview=hacker`);
  await expect(page.getByText('ПЕРЕГЛЯД')).toHaveCount(0);
  await context.close();
});

test('the banner never covers the board: Full HD and 4K, English, a very long organization name', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const longName =
    'Комунальне некомерційне підприємство «Міська клінічна лікарня швидкої медичної допомоги» '.repeat(
      2,
    );
  for (const size of [
    { width: 1920, height: 1080 },
    { width: 3840, height: 2160 },
  ]) {
    const context = await browser.newContext({ locale: 'uk-UA', viewport: size });
    const page = await context.newPage();
    for (const tpl of ['medical', 'education', 'sport', 'culture', 'transport'] as const) {
      await page.goto(`${playerUrl()}/?preview=${tpl}&theme=blue&lang=en`);
      await expect(page.locator('.preview-banner')).toHaveText(
        'PREVIEW — demo data, not your schedule',
      );
      await expect(page.locator('.boot')).toHaveCount(0, { timeout: 15_000 });
      if (tpl === 'medical') {
        await page.evaluate((text) => {
          const org = document.querySelector('.org');
          if (org) org.textContent = text;
          window.dispatchEvent(new Event('resize'));
        }, longName);
        // The board measures its rows again after the header changed its height.
        await page.waitForTimeout(1500);
      }
      // Every element of the board that carries text of its own against the banner box.
      const overlaps = await page.evaluate(() => {
        // The whole strip (pager, banner), not only the banner: no row may reach under it.
        const banner = document.querySelector('.strip')!.getBoundingClientRect();
        const hits: string[] = [];
        for (const el of document.querySelectorAll('.stage *')) {
          if (el.closest('.strip') || el.closest('.sector-measure')) continue;
          const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim());
          if (!own) continue;
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) continue;
          const clipped = getComputedStyle(el).visibility === 'hidden';
          if (clipped) continue;
          if (
            r.left < banner.right &&
            r.right > banner.left &&
            r.top < banner.bottom &&
            r.bottom > banner.top
          )
            hits.push(`${el.className}: ${el.textContent?.slice(0, 30)}`);
        }
        return hits;
      });
      expect(overlaps, `${tpl} ${size.width}`).toEqual([]);
      if (tpl === 'medical') {
        await page.screenshot({
          path: path.join(shots, `screen-template-banner-${size.width}.png`),
        });
      }
    }
    await context.close();
  }
});

test('a closed product: its template stays, read-only, and can be left for an open one', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const suffix = `-tpl${RUN}`;
  const org = await createSecondOrg(7, suffix);
  try {
    await withDb(async (db) => {
      const base = {
        organizationId: org.id,
        limits: { screens: 5, branches: 5, users: 5 },
        startsAt: new Date('2026-01-01T00:00:00Z'),
        createdBy: 'e2e',
      };
      await db.entitlement.create({
        data: { ...base, productCode: 'medical', status: 'active', endsAt: new Date('2100-01-01') },
      });
      await db.entitlement.create({
        data: { ...base, productCode: 'sport', status: 'closed', endsAt: new Date('2026-06-01') },
      });
      await db.screen.create({
        data: { organizationId: org.id, name: 'Закритий спорт', template: 'sport' },
      });
    });
    const page = await (await browser.newContext({ locale: 'uk-UA' })).newPage();
    await page.goto(cabinetUrl());
    await page.getByLabel('Логін').fill(`${ORG2_LOGIN}${suffix}`);
    await page.getByLabel('Пароль', { exact: true }).fill(ORG2_PASSWORD);
    await loginGate();
    await page.getByLabel('Пароль', { exact: true }).press('Enter');
    await page
      .getByRole('navigation', { name: 'Розділи' })
      .getByRole('link', { name: 'Екрани' })
      .click();
    await page.getByRole('button', { name: 'Перенести: Закритий спорт' }).click();
    const panel = page.getByRole('group', { name: 'Редагування екрана Закритий спорт' });
    const template = panel.getByLabel('Шаблон табло екрана Закритий спорт');
    await expect(template).toHaveValue('sport');
    await expect(panel.getByText(/Доступ до продукту завершено/)).toBeVisible();
    await expect(panel.getByLabel(/^Зал екрана/)).toHaveCount(0);
    await page.screenshot({ path: path.join(shots, 'screen-template-closed.png') });
    await template.selectOption({ label: 'Лікарі (МедТабло)' });
    await panel.getByRole('button', { name: 'Зберегти' }).click();
    await expect(page.getByText('Екран «Закритий спорт» збережено').first()).toBeVisible();
    await expect(page.getByRole('row', { name: /Закритий спорт/ })).toContainText(
      'Лікарі (МедТабло)',
    );
    await page.context().close();
  } finally {
    await withDb((db) => db.entitlement.deleteMany({ where: { organizationId: org.id } }));
    await org.remove().catch(() => undefined);
  }
});

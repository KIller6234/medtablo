/// <reference lib="dom" />
import { expect, test, type Page } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { DEMO_ORG_ID } from '../apps/server/src/seed.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';
import { loginGate } from './support/login-gate.js';

// Manually created browser contexts + the config's `retain-on-failure` trace once raced on the
// artifacts folder (ENOENT in ctx.close()); this spec needs no trace.
test.use({ trace: 'off' });

const cabinetUrl = () => process.env.E2E_CABINET_URL!;
const playerUrl = () => process.env.E2E_PLAYER_URL!;

const COUNT = 40;
const PAGE_MS = 10_000; // PAGE_SECONDS of the player
const ORIGINAL = { name: 'Дитяча поліклініка', subtitle: 'Розклад прийому лікарів' };
const LONG_NAME = 'Христофоровська-Ґжицька Олександра-Вікторія Левківна-Максимівна';
const LONG_SPEC = 'Лікар-невролог-реабілітолог вищої категорії, дитячий та підлітковий напрям';
const LONG_NOTE =
  'Прийом за попереднім записом, приносити направлення та результати попередніх обстежень, вхід з бічного двору';
const HOURS = '08:00–14:00';
const FREE_TEXT = 'за попереднім записом'; // a free-text value in the narrow Friday column

/** No day cell may clip its content (free text must wrap, not be cut on the right). */
async function expectNoClippedDayCells(page: Page) {
  const clipped = await page.evaluate(() =>
    [...document.querySelectorAll('table.sched:not(.measure) td.c-day')]
      .filter((td) => td.scrollWidth > td.clientWidth + 1)
      .map((td) => td.textContent),
  );
  expect(clipped).toEqual([]);
}

async function expectLayoutIntact(page: Page) {
  const m = await page.evaluate(() => {
    const f = document.querySelector('footer.pager')!.getBoundingClientRect();
    return {
      footerTop: f.top,
      footerBottom: f.bottom,
      vh: window.innerHeight,
      scrollH: document.documentElement.scrollHeight,
      bodyScrollH: document.body.scrollHeight,
    };
  });
  expect(m.footerBottom).toBeLessThanOrEqual(m.vh + 1);
  expect(m.footerTop).toBeGreaterThanOrEqual(0);
  expect(m.scrollH).toBeLessThanOrEqual(m.vh + 1);
}

// The stack is shared by all specs: put the organization and the schedule back as they were.
test.afterAll(async () => {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    await db.doctor.deleteMany({ where: { organizationId: DEMO_ORG_ID } });
    await db.language.deleteMany({ where: { organizationId: DEMO_ORG_ID, code: 'de' } });
    await db.settings.updateMany({
      where: { organizationId: DEMO_ORG_ID },
      data: { langRotation: { langs: ['uk'], seconds: 15 } },
    });
    await db.organization.update({
      where: { id: DEMO_ORG_ID },
      data: { name: ORIGINAL.name, subtitle: ORIGINAL.subtitle, largeText: false, theme: 'blue' },
    });
  } finally {
    await db.$disconnect();
  }
});

for (const vp of [
  { width: 1920, height: 1080 },
  { width: 1366, height: 768 },
  { width: 1024, height: 600 },
]) {
  test(`worst-case board ${vp.width}x${vp.height}: footer stays visible, every doctor is reached`, async ({
    page: admin,
    browser,
  }) => {
    test.setTimeout(360_000);
    const db = createPrisma(process.env.E2E_DATABASE_URL!);
    let names: string[];
    try {
      const floor = await db.floor.findFirstOrThrow({
        where: { organizationId: DEMO_ORG_ID },
        orderBy: { number: 'asc' },
      });
      await db.doctor.deleteMany({ where: { organizationId: DEMO_ORG_ID } });
      await db.organization.update({
        where: { id: DEMO_ORG_ID },
        data: {
          name: 'Комунальне некомерційне підприємство «Міська дитяча клінічна лікарня» '
            .repeat(2)
            .slice(0, 120),
          subtitle: 'Консультативно-діагностичний центр, поліклінічне відділення №3, '
            .repeat(2)
            .slice(0, 120),
          largeText: true,
          theme: 'contrast',
        },
      });
      names = Array.from({ length: COUNT }, (_, i) => `${LONG_NAME} ${i + 1}`);
      await db.doctor.createMany({
        data: names.map((name, i) => ({
          organizationId: DEMO_ORG_ID,
          floorId: floor.id,
          spec: `${LONG_SPEC} ${i + 1}`,
          name,
          cabinet: String(100 + i),
          hours: [HOURS, HOURS, HOURS, HOURS, i % 3 === 0 ? FREE_TEXT : HOURS],
          note: LONG_NOTE,
          isOff: i % 7 === 0,
          sortOrder: i,
        })),
      });
    } finally {
      await db.$disconnect();
    }

    await admin.goto(cabinetUrl());
    await admin.getByLabel('Логін').fill(ADMIN_LOGIN);
    await admin.getByLabel('Пароль').fill(ADMIN_PASSWORD);
    await loginGate();
    await admin.getByRole('button', { name: 'Увійти' }).click();

    const ctx = await browser.newContext({ locale: 'uk-UA', viewport: vp });
    const player = await ctx.newPage();
    try {
      await player.goto(playerUrl());
      const code = ((await player.locator('.pair-code').getAttribute('aria-label')) ?? '').replace(
        /\s/g,
        '',
      );
      await admin.getByRole('link', { name: 'Екрани' }).click();
      await admin.getByRole('button', { name: 'Підключити екран' }).click();
      const dialog = admin.getByRole('dialog', { name: 'Підключення екрана' });
      await dialog.getByLabel('Код з екрана').fill(code);
      await dialog.getByRole('button', { name: 'Далі' }).click();
      await dialog.getByLabel('Назва екрана').fill(`Worst ${vp.width}`);
      const select = dialog.getByLabel('Поверх');
      const value = await select
        .locator('option', { hasText: /^Поверх 1\b/ })
        .getAttribute('value');
      await select.selectOption(value!);
      await dialog.getByRole('button', { name: 'Підключити', exact: true }).click();
      await expect(dialog).toBeHidden();

      const body = player.locator('table.sched:not(.measure) tbody tr');
      await expect(body.first()).toBeVisible();
      await expect(player.locator('footer.pager')).toBeVisible();

      const seen = new Set<string>();
      let pagesSeen = 0;
      let lastPager = '';
      // One full cycle of the pages plus a margin. Monotonic clock: the wall clock of a VM can jump.
      const started = performance.now();
      let totalPages = 1;
      while (seen.size < COUNT && performance.now() - started < (totalPages + 3) * PAGE_MS) {
        await expectLayoutIntact(player);
        await expectNoClippedDayCells(player);
        const pager = (await player.locator('footer.pager').textContent()) ?? '';
        if (pager !== lastPager) {
          lastPager = pager;
          pagesSeen += 1;
          totalPages = Math.max(totalPages, Number(/(\d+)\s*$/.exec(pager)?.[1] ?? 1));
        }
        // Long words carry soft hyphens (syllable breaks); the names are compared without them.
        const texts = (await body.locator('td').allTextContents()).map((s) =>
          s.replaceAll('\u00ad', ''),
        );
        const joined = texts.join('\n');
        for (const n of names) if (joined.includes(n)) seen.add(n);
        await player.waitForTimeout(1000);
      }
      const missing = names.filter((n) => !seen.has(n));
      expect(missing).toEqual([]);
      expect(pagesSeen).toBeGreaterThan(1);
      await player.screenshot({ path: `docs/screenshots/m3-worst-board-${vp.width}.png` });
    } finally {
      await ctx.close();
    }
  });
}

// The longest realistic column headings (German, a 25-character label) next to the English ones:
// every heading stays inside its own cell, the texts of neighbours do not touch.
const DE_LONG = {
  locale: 'de-DE',
  doctor: 'Fachrichtung und Funktion',
  name: 'Name der Ärztin / des Arztes',
  cab: 'Zimmernummer',
  day1: 'Montag',
  day2: 'Dienstag',
  day3: 'Mittwoch',
  day4: 'Donnerstag',
  day5: 'Freitag',
};

for (const vp of [
  { width: 1920, height: 1080 },
  { width: 1024, height: 600 },
]) {
  test(`long column headings ${vp.width}x${vp.height}: no overlap between neighbouring header cells`, async ({
    page: admin,
    browser,
  }) => {
    test.setTimeout(120_000);
    const db = createPrisma(process.env.E2E_DATABASE_URL!);
    try {
      const floor = await db.floor.findFirstOrThrow({
        where: { organizationId: DEMO_ORG_ID },
        orderBy: { number: 'asc' },
      });
      await db.doctor.deleteMany({ where: { organizationId: DEMO_ORG_ID } });
      await db.organization.update({
        where: { id: DEMO_ORG_ID },
        data: { largeText: true, theme: 'blue' },
      });
      await db.language.deleteMany({ where: { organizationId: DEMO_ORG_ID, code: 'de' } });
      await db.language.create({
        data: { organizationId: DEMO_ORG_ID, code: 'de', name: 'Deutsch', strings: DE_LONG },
      });
      await db.doctor.create({
        data: {
          organizationId: DEMO_ORG_ID,
          floorId: floor.id,
          spec: 'Терапевт',
          name: 'Іваненко Марія Петрівна',
          cabinet: '101',
          hours: [HOURS, HOURS, HOURS, HOURS, HOURS],
        },
      });
    } finally {
      await db.$disconnect();
    }

    await admin.goto(cabinetUrl());
    await admin.getByLabel('Логін').fill(ADMIN_LOGIN);
    await admin.getByLabel('Пароль').fill(ADMIN_PASSWORD);
    await loginGate();
    await admin.getByRole('button', { name: 'Увійти' }).click();

    const ctx = await browser.newContext({ locale: 'uk-UA', viewport: vp });
    const player = await ctx.newPage();
    try {
      await player.goto(playerUrl());
      const code = ((await player.locator('.pair-code').getAttribute('aria-label')) ?? '').replace(
        /\s/g,
        '',
      );
      await admin.getByRole('link', { name: 'Екрани' }).click();
      await admin.getByRole('button', { name: 'Підключити екран' }).click();
      const dialog = admin.getByRole('dialog', { name: 'Підключення екрана' });
      await dialog.getByLabel('Код з екрана').fill(code);
      await dialog.getByRole('button', { name: 'Далі' }).click();
      await dialog.getByLabel('Назва екрана').fill(`Headings ${vp.width}`);
      const select = dialog.getByLabel('Поверх');
      const value = await select
        .locator('option', { hasText: /^Поверх 1\b/ })
        .getAttribute('value');
      await select.selectOption(value!);
      await dialog.getByRole('button', { name: 'Підключити', exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(player.locator('table.sched:not(.measure) tbody tr').first()).toBeVisible();

      for (const lang of ['de', 'en']) {
        // Through the admin API, not the database: a write that bypasses the tenant hook cannot
        // invalidate the server's state cache (the board would keep the old rotation).
        const status = await admin.evaluate(
          async (langs) => {
            const r = await fetch('/api/settings/lang-rotation', {
              method: 'PUT',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ langs, seconds: 15 }),
            });
            return r.status;
          },
          [lang],
        );
        expect(status).toBe(200);
        await player.reload();
        await expect(player.locator('.stage')).toHaveAttribute('lang', lang);
        const m = await player.evaluate(() => {
          const ths = [...document.querySelectorAll('table.sched:not(.measure) thead th')];
          return ths.map((th) => {
            const cell = th.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(th);
            const text = range.getBoundingClientRect();
            return {
              label: th.textContent,
              left: cell.left,
              right: cell.right,
              textLeft: text.left,
              textRight: text.right,
              padL: parseFloat(getComputedStyle(th).paddingLeft),
              padR: parseFloat(getComputedStyle(th).paddingRight),
              clipped: th.scrollWidth > th.clientWidth + 1,
              title: th.getAttribute('title'),
              height: cell.height,
            };
          });
        });
        for (let i = 0; i < m.length - 1; i++) {
          // Cells do not overlap.
          expect(m[i]!.right, `${lang} cell ${m[i]!.label}`).toBeLessThanOrEqual(
            m[i + 1]!.left + 0.5,
          );
          // What is VISIBLE of a heading ends inside its own cell (a cut label is clipped to the
          // cell, so its visible edge is the cell's content edge), and neighbours' visible texts do not touch.
          const visRight = m[i]!.clipped ? m[i]!.right - m[i]!.padR : m[i]!.textRight;
          const visLeft = m[i + 1]!.clipped ? m[i + 1]!.left + m[i + 1]!.padL : m[i + 1]!.textLeft;
          expect(visRight, `${lang} text ${m[i]!.label}`).toBeLessThanOrEqual(m[i]!.right + 0.5);
          expect(
            visLeft - visRight,
            `${lang}: ${m[i]!.label} | ${m[i + 1]!.label}`,
          ).toBeGreaterThanOrEqual(vp.width >= 1920 ? 8 : 3);
        }
        // A cut label keeps its full text in `title`; every heading is one line (same height).
        for (const h of m) if (h.clipped) expect(h.title).toBe(h.label);
        expect(new Set(m.map((h) => Math.round(h.height))).size).toBe(1);
        await player.screenshot({ path: `docs/screenshots/i18n/headings-${lang}-${vp.width}.png` });
      }
    } finally {
      await ctx.close();
    }
  });
}

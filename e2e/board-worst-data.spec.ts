/// <reference lib="dom" />
import { expect, test, type Page } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { DEMO_ORG_ID } from '../apps/server/src/seed.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';

const adminUrl = () => process.env.E2E_ADMIN_URL!;
const playerUrl = () => process.env.E2E_PLAYER_URL!;

const COUNT = 40;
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
    test.setTimeout(240_000);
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

    await admin.goto(adminUrl());
    await admin.getByLabel('Логін').fill(ADMIN_LOGIN);
    await admin.getByLabel('Пароль').fill(ADMIN_PASSWORD);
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
      const deadline = Date.now() + 200_000;
      while (seen.size < COUNT && Date.now() < deadline) {
        await expectLayoutIntact(player);
        await expectNoClippedDayCells(player);
        const pager = (await player.locator('footer.pager').textContent()) ?? '';
        if (pager !== lastPager) {
          lastPager = pager;
          pagesSeen += 1;
        }
        const texts = await body.locator('td').allTextContents();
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

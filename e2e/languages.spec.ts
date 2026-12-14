import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { DEMO_ORG_ID } from '../apps/server/src/seed.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';
import { loginGate } from './support/login-gate.js';

test.use({ trace: 'off' }); // manual contexts + retained trace raced on the artifacts folder

const cabinetUrl = () => process.env.E2E_CABINET_URL!;
const playerUrl = () => process.env.E2E_PLAYER_URL!;
const SHOTS = 'docs/screenshots/i18n';

/** A long language on purpose: German words are the longest the board has to hold. */
const DE = {
  locale: 'de-DE',
  doctor: 'Fachrichtung',
  name: 'Name der Ärztin / des Arztes',
  cab: 'Zimmer',
  floorCol: 'Etage',
  floorTitle: '{n}. Etage',
  allFloors: 'Alle Etagen',
  // Abbreviations, as a localizer would enter them (the board shows five narrow day columns).
  day1: 'Mo',
  day2: 'Di',
  day3: 'Mi',
  day4: 'Do',
  day5: 'Fr',
  none: 'Keine Sprechstunde',
  noHours: 'keine Sprechstunde',
  page: 'Seite {p} von {n}',
  empty: 'Noch kein Sprechstundenplan',
  logoAlt: 'Logo des Krankenhauses',
};

const db = () => createPrisma(process.env.E2E_DATABASE_URL!);

test.beforeAll(async () => {
  const d = db();
  try {
    await d.doctor.deleteMany({ where: { organizationId: DEMO_ORG_ID } });
    await d.language.deleteMany({ where: { organizationId: DEMO_ORG_ID, code: 'de' } });
    await d.language.create({
      data: { organizationId: DEMO_ORG_ID, code: 'de', name: 'Deutsch', strings: DE },
    });
    const floor = await d.floor.findFirstOrThrow({
      where: { organizationId: DEMO_ORG_ID, number: 1 },
    });
    await d.doctor.createMany({
      data: [
        ['Терапевт', 'Іваненко Марія Петрівна', '101'],
        ['Гастроентеролог', 'Щербина Олександр Миколайович', '102'],
        ['Хірург', 'Згурський Юрій Андрійович', '103'],
      ].map(([spec, name, cabinet], i) => ({
        organizationId: DEMO_ORG_ID,
        floorId: floor.id,
        spec: spec!,
        name: name!,
        cabinet: cabinet!,
        hours: ['08:00–14:00', '09:00–15:00', '', '10:00–16:00', '08:00–12:00'],
        sortOrder: i,
      })),
    });
  } finally {
    await d.$disconnect();
  }
});

test.afterAll(async () => {
  const d = db();
  try {
    await d.doctor.deleteMany({ where: { organizationId: DEMO_ORG_ID } });
    await d.language.deleteMany({ where: { organizationId: DEMO_ORG_ID, code: 'de' } });
    await d.settings.updateMany({
      where: { organizationId: DEMO_ORG_ID },
      // Back to the baseline of the e2e stack (Ukrainian only, see support/seed-empty.ts).
      data: { langRotation: { langs: ['uk'], seconds: 15 } },
    });
  } finally {
    await d.$disconnect();
  }
});

async function pair(admin: Page, code: string) {
  await admin.getByRole('link', { name: 'Екрани' }).click();
  await admin.getByRole('button', { name: 'Підключити екран' }).click();
  const dialog = admin.getByRole('dialog', { name: 'Підключення екрана' });
  await dialog.getByLabel('Код з екрана').fill(code);
  await dialog.getByRole('button', { name: 'Далі' }).click();
  await dialog.getByLabel('Назва екрана').fill('Мови e2e');
  const select = dialog.getByLabel('Поверх');
  const value = await select.locator('option', { hasText: /^Поверх 1\b/ }).getAttribute('value');
  await select.selectOption(value!);
  await dialog.getByRole('button', { name: 'Підключити', exact: true }).click();
  await expect(dialog).toBeHidden();
}

/** The language list of the tab (task 4.3b: one list, one switch per language). */
const rotation = (p: Page) => p.getByRole('group', { name: 'Які мови показувати' });
const htmlLang = (p: Page) => p.evaluate(() => document.documentElement.lang);

test('task 4.2: the admin chooses languages and the interval; the board rotates and keeps its layout in uk, en and de', async ({
  page: admin,
  browser,
}) => {
  await admin.goto(cabinetUrl());
  await admin.getByLabel('Логін').fill(ADMIN_LOGIN);
  await admin.getByLabel('Пароль').fill(ADMIN_PASSWORD);
  await loginGate();
  await admin.getByRole('button', { name: 'Увійти' }).click();
  // A specific heading: the login page has an h1 too, so a refused login must not pass here.
  await expect(admin.getByRole('heading', { level: 1, name: 'Розклад' })).toBeVisible();

  // A board with a controlled clock: it starts at a round time and moves only when we say so.
  const ctx = await browser.newContext({
    locale: 'uk-UA',
    viewport: { width: 1920, height: 1080 },
    reducedMotion: 'reduce', // steady screenshots; the fade itself is CSS
  });
  const player = await ctx.newPage();
  await player.clock.install({ time: new Date('2026-01-07T10:00:00Z') });
  try {
    await player.goto(playerUrl());
    const label = await player.locator('.pair-code').getAttribute('aria-label');
    const code = (label ?? '').replace(/\s/g, '');
    expect(code).toMatch(/^\d{6}$/);
    await pair(admin, code);
    await expect(player.getByText('Іваненко Марія Петрівна')).toBeVisible();

    // The tab: only uk is chosen at first (the e2e baseline); add en and de, 10 s.
    await admin.getByRole('link', { name: 'Мови' }).click();
    await expect(admin.getByRole('heading', { level: 1, name: 'Мови' })).toBeVisible();
    await expect(rotation(admin).getByRole('checkbox', { name: /Українська/ })).toBeChecked();
    await expect(rotation(admin).getByRole('checkbox', { name: /English/ })).not.toBeChecked();
    await expect(rotation(admin).getByRole('checkbox', { name: /Deutsch/ })).not.toBeChecked();
    await rotation(admin)
      .getByRole('checkbox', { name: /English/ })
      .check();
    await rotation(admin)
      .getByRole('checkbox', { name: /Deutsch/ })
      .check();
    await admin.getByLabel('Змінювати мову кожні (секунд)').fill('10');
    await admin.getByRole('button', { name: 'Зберегти мови' }).click();
    await expect(admin.getByText(/Збережено\. Табло оновиться/).first()).toBeVisible();
    const { violations } = await new AxeBuilder({ page: admin })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(violations.map((v) => v.id)).toEqual([]);

    // The board reads the new settings on load (the WebSocket push arrives with 5.1).
    await player.reload();
    await expect(player.getByText('Іваненко Марія Петрівна')).toBeVisible();

    const order = ['uk', 'en', 'de'];
    const boxOf = async () => {
      const t = await player.locator('table.sched:not(.measure)').boundingBox();
      const pager = await player.locator('.pager').boundingBox();
      const rows = await player.locator('tbody tr').count();
      return { t, pager, rows };
    };
    const seen: Record<string, Awaited<ReturnType<typeof boxOf>>> = {};
    let current = await htmlLang(player);
    expect(order).toContain(current);
    for (let i = 0; i < 3; i++) {
      const lang = current;
      // The stage is in the language of the page and carries the same lang.
      await expect(player.locator('.stage')).toHaveAttribute('lang', lang);
      seen[lang] = await boxOf();
      await player.screenshot({ path: `${SHOTS}/board-${lang}.png` });
      // The board must not overflow its stage horizontally or push the footer out of it.
      const fits = await player.evaluate(() => {
        const s = document.querySelector('.stage')!.getBoundingClientRect();
        const p = document.querySelector('.pager')!.getBoundingClientRect();
        const t = document.querySelector('table.sched:not(.measure)')!;
        return {
          pagerInside: p.bottom <= s.bottom + 1 && p.right <= s.right + 1,
          noScroll: t.scrollWidth <= t.clientWidth + 1,
          scroll: [t.scrollWidth, t.clientWidth],
        };
      });
      expect(fits.pagerInside, lang).toBe(true);
      expect(fits.noScroll, JSON.stringify({ lang, ...fits })).toBe(true);
      // Ten seconds later the next language of the cycle is on screen.
      await player.clock.runFor(10_000);
      const next = order[(order.indexOf(lang) + 1) % 3]!;
      await expect.poll(() => htmlLang(player)).toBe(next);
      current = next;
    }
    // Texts differ per language, the frame does not: same table box and the same pager line.
    for (const lang of ['en', 'de']) {
      expect(seen[lang]!.t).toEqual(seen.uk!.t);
      expect(seen[lang]!.pager!.y).toBe(seen.uk!.pager!.y);
      expect(seen[lang]!.rows).toBe(seen.uk!.rows);
    }

    // Choosing one language stops the rotation.
    await rotation(admin)
      .getByRole('checkbox', { name: /Українська/ })
      .uncheck();
    await rotation(admin)
      .getByRole('checkbox', { name: /Deutsch/ })
      .uncheck();
    await admin.getByRole('button', { name: 'Зберегти мови' }).click();
    await expect(admin.getByText(/Збережено\. Табло оновиться/).first()).toBeVisible();
    await player.reload();
    await expect(player.getByRole('columnheader', { name: 'Doctor' })).toBeVisible();
    await player.clock.runFor(60_000);
    await expect(player.getByRole('columnheader', { name: 'Doctor' })).toBeVisible();
    expect(await htmlLang(player)).toBe('en');
  } finally {
    await ctx.close();
  }
});

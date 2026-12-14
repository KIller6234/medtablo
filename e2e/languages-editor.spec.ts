import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import argon2 from 'argon2';
import { createPrisma } from '../apps/server/src/db.js';
import { DEMO_ORG_ID } from '../apps/server/src/seed.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';
import { loginGate } from './support/login-gate.js';

// Task 4.3b: the "Мови" tab and the translation editor, through the real admin UI.
test.use({ trace: 'off' }); // manual contexts + retained trace raced on the artifacts folder

const cabinetUrl = () => process.env.E2E_CABINET_URL!;
const playerUrl = () => process.env.E2E_PLAYER_URL!;
const SHOTS = 'docs/screenshots/i18n';
const PASSWORD = 'e2e-Role-Password-12345';

const db = () => createPrisma(process.env.E2E_DATABASE_URL!);

async function clean(d: ReturnType<typeof db>) {
  await d.doctor.deleteMany({ where: { organizationId: DEMO_ORG_ID } });
  await d.language.deleteMany({
    where: { organizationId: DEMO_ORG_ID, code: { in: ['de', 'pl'] } },
  });
  await d.user.deleteMany({ where: { login: { in: ['e2e-editor', 'e2e-viewer'] } } });
  await d.settings.updateMany({
    where: { organizationId: DEMO_ORG_ID },
    data: { langRotation: { langs: ['uk'], seconds: 15 } },
  });
  // Translations written by the test must not leak into other specs.
  await d.floor.updateMany({ where: { organizationId: DEMO_ORG_ID }, data: { translations: {} } });
  await d.organization.update({ where: { id: DEMO_ORG_ID }, data: { translations: {} } });
}

test.beforeAll(async () => {
  const d = db();
  try {
    await clean(d);
    const floor = await d.floor.findFirstOrThrow({
      where: { organizationId: DEMO_ORG_ID, number: 1 },
    });
    await d.doctor.createMany({
      data: [
        ['Терапевт', 'Іваненко Марія Петрівна', '101'],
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
    await clean(d);
  } finally {
    await d.$disconnect();
  }
});

/** Waits for the role's first tab (a specific heading: the login page has an h1 too). */
async function login(page: Page, loginName: string, password: string, firstTab = 'Розклад') {
  await page.goto(cabinetUrl());
  await page.getByLabel('Логін').fill(loginName);
  await page.getByLabel('Пароль').fill(password);
  await loginGate();
  await page.getByRole('button', { name: 'Увійти' }).click();
  await expect(page.getByRole('heading', { level: 1, name: firstTab })).toBeVisible();
}

/** Ids on the page are unique and every aria reference points at an element. */
const idProblems = (page: Page) =>
  page.evaluate(() => {
    const ids = [...document.querySelectorAll('[id]')].map((e) => e.id);
    const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
    const broken: string[] = [];
    for (const el of document.querySelectorAll('[aria-labelledby],[aria-describedby]'))
      for (const attr of ['aria-labelledby', 'aria-describedby'])
        for (const ref of (el.getAttribute(attr) ?? '').split(' ').filter(Boolean))
          if (!document.getElementById(ref)) broken.push(ref);
    return [...dup, ...broken];
  });

/**
 * Tabs through the whole form from its first field and returns every focused element that ended
 * (partly) under the sticky save bar. WCAG 2.4.11: a focused control is never hidden by the bar.
 */
async function hiddenUnderBar(page: Page, first: Locator, steps: number): Promise<string[]> {
  await first.focus();
  const bad: string[] = [];
  for (let i = 0; i < steps; i++) {
    const r = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      const bar = document.querySelector<HTMLElement>('[data-save-bar]');
      if (!el || !bar) return { done: true, hidden: '' };
      if (bar.contains(el)) return { done: true, hidden: '' };
      const sticky = getComputedStyle(bar).position === 'sticky';
      const a = el.getBoundingClientRect();
      const b = bar.getBoundingClientRect();
      const hidden = sticky && a.bottom > b.top + 1 && a.top < b.bottom;
      return {
        done: false,
        hidden: hidden ? `${el.tagName}[${el.getAttribute('data-key') ?? el.id}]` : '',
      };
    });
    if (r.hidden) bad.push(r.hidden);
    if (r.done) break;
    await page.keyboard.press('Tab');
  }
  return bad;
}

const axe = async (page: Page) =>
  (
    await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  ).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);

async function pair(admin: Page, code: string) {
  await admin.getByRole('link', { name: 'Екрани' }).click();
  await admin.getByRole('button', { name: 'Підключити екран' }).click();
  const dialog = admin.getByRole('dialog', { name: 'Підключення екрана' });
  await dialog.getByLabel('Код з екрана').fill(code);
  await dialog.getByRole('button', { name: 'Далі' }).click();
  await dialog.getByLabel('Назва екрана').fill('Редактор мов e2e');
  const select = dialog.getByLabel('Поверх');
  const value = await select.locator('option', { hasText: /^Поверх 1\b/ }).getAttribute('value');
  await select.selectOption(value!);
  await dialog.getByRole('button', { name: 'Підключити', exact: true }).click();
  await expect(dialog).toBeHidden();
}

test('task 4.3b: the admin creates "de", translates strings, a doctor and a floor, it persists, and the board shows the German string', async ({
  page: admin,
  browser,
}) => {
  await admin.setViewportSize({ width: 1280, height: 800 });
  await login(admin, ADMIN_LOGIN, ADMIN_PASSWORD);
  await admin.getByRole('link', { name: 'Мови' }).click();
  await expect(admin.getByRole('heading', { level: 1, name: 'Мови' })).toBeVisible();
  const list = admin.getByRole('group', { name: 'Які мови показувати' });
  await expect(list).toBeVisible();
  // One list: one save button, one switch per language.
  await expect(admin.getByRole('button', { name: 'Зберегти мови' })).toHaveCount(1);

  // Create the language with the keyboard-friendly dialog.
  await admin.getByRole('button', { name: 'Додати мову' }).click();
  const dialog = admin.getByRole('dialog', { name: 'Нова мова' });
  await expect(dialog.getByLabel('Код мови')).toBeFocused();
  await dialog.getByLabel('Код мови').fill('de');
  await dialog.getByLabel('Назва мови').fill('Deutsch');
  await dialog.getByLabel('Назва мови').press('Enter');
  await expect(dialog).toBeHidden();
  const row = admin.locator('li[data-code="de"]');
  await expect(row.getByText('Немає перекладів')).toBeVisible();
  await expect(row.getByText(/табло показує цю мову українською/)).toBeVisible();
  await expect(
    admin.getByRole('group', { name: 'Не показуються' }).locator('li[data-code="de"]'),
  ).toBeVisible();
  expect(await axe(admin)).toEqual([]);
  expect(await idProblems(admin)).toEqual([]);
  await admin.screenshot({ path: `${SHOTS}/languages-tab-1280.png`, fullPage: true });
  await row.screenshot({ path: `${SHOTS}/languages-row-no-translations.png` });

  // Open the editor; the heading takes the focus and names the page.
  await row.getByRole('link', { name: /Редагувати/ }).click();
  const heading = admin.getByRole('heading', { name: 'Переклади: Deutsch (de)' });
  await expect(heading).toBeFocused();
  await expect(admin).toHaveTitle('Переклади: Deutsch (de) — Мови — МедТабло');
  expect(await axe(admin)).toEqual([]);

  // Strings tab: a few strings, saved with Enter.
  const str = (key: string) => admin.locator(`input[data-key="${key}"]`);
  await str('locale').fill('de-DE');
  await str('doctor').fill('Fachrichtung');
  await str('name').fill('Name der Ärztin / des Arztes');
  await str('day1').fill('Mo');
  await str('page').fill('Seite {p} von {n}');
  await expect(admin.getByRole('button', { name: 'Зберегти (змін: 5)' })).toBeVisible();
  await admin.evaluate(() => window.scrollTo(0, 0));
  await admin.screenshot({ path: `${SHOTS}/languages-editor-strings-1280.png` });

  // WCAG 2.4.11: Tab through every field with the sticky bar showing: nothing ends under it.
  expect(await hiddenUnderBar(admin, str('locale'), 120)).toEqual([]);

  await str('page').press('Enter');
  await expect(admin.getByText(/Збережено\. Змінено рядків: 5/).first()).toBeVisible();

  // A bad placeholder is refused with a message tied to the field; the bar counts it.
  await str('floorTitle').fill('Etage');
  await admin.getByRole('button', { name: /^Зберегти/ }).click();
  await expect(str('floorTitle')).toBeFocused();
  await expect(str('floorTitle')).toHaveAttribute('aria-invalid', 'true');
  await expect(admin.getByText('Полів з помилками: 1')).toBeVisible();
  await str('floorTitle').fill('{n}. Etage');
  await admin.getByRole('button', { name: /^Зберегти/ }).click();
  await expect(admin.getByText(/Збережено\. Змінено рядків: 1/).first()).toBeVisible();

  // The unsaved-changes guard: a draft, then a click on another section asks first.
  await str('cab').fill('Zimmer');
  await admin.getByRole('link', { name: 'Розклад' }).click();
  const guard = admin.getByRole('alertdialog', { name: 'Є незбережені зміни' });
  await expect(guard).toBeVisible();
  await expect(guard.getByRole('button', { name: 'Залишитись' })).toBeFocused();
  await admin.keyboard.press('Escape');
  await expect(guard).toBeHidden();
  await expect(admin).toHaveURL(/#\/languages\/de$/);
  await expect(str('cab')).toHaveValue('Zimmer');
  await str('cab').fill('');

  // Doctors tab by keyboard (arrows move the focus, Enter selects).
  await admin.getByRole('tab', { name: 'Рядки' }).focus();
  await admin.keyboard.press('ArrowRight');
  await expect(admin.getByRole('tab', { name: 'Лікарі' })).toBeFocused();
  await admin.keyboard.press('Enter');
  await expect(admin.getByRole('table', { name: /Переклади лікарів/ })).toBeVisible();
  expect(await idProblems(admin)).toEqual([]);
  await admin.getByRole('textbox', { name: /^Спеціальність Іваненко/ }).fill('Internistin');
  await admin.getByRole('textbox', { name: /^ПІБ Іваненко/ }).fill('Ivanenko Mariia');
  await admin.evaluate(() => window.scrollTo(0, 0));
  await admin.screenshot({ path: `${SHOTS}/languages-editor-doctors-1280.png` });
  expect(await axe(admin)).toEqual([]);
  await admin.getByRole('button', { name: 'Зберегти (змін: 2)' }).click();
  await expect(admin.getByText(/Змінено лікарів: 1/).first()).toBeVisible();

  // Floors and organization tab.
  await admin.getByRole('tab', { name: 'Поверхи' }).click();
  await admin.getByRole('textbox', { name: /^Назва закладу$/ }).fill('Kinderklinik');
  const floor1 = admin.getByRole('textbox', { name: /^Назва поверху Поверх 1/ });
  await floor1.fill('Erdgeschoss');
  expect(await axe(admin)).toEqual([]);
  expect(await idProblems(admin)).toEqual([]);
  await admin.getByRole('button', { name: /^Зберегти/ }).click();
  await expect(admin.getByText(/Змінено записів: 2/).first()).toBeVisible();

  // Reload: everything is still there.
  await admin.reload();
  await expect(heading).toBeVisible();
  await expect(str('doctor')).toHaveValue('Fachrichtung');
  await expect(str('page')).toHaveValue('Seite {p} von {n}');
  await admin.getByRole('tab', { name: 'Лікарі' }).click();
  await expect(admin.getByRole('textbox', { name: /^ПІБ Іваненко/ })).toHaveValue(
    'Ivanenko Mariia',
  );
  await expect(admin.getByRole('textbox', { name: /^Спеціальність Іваненко/ })).toHaveValue(
    'Internistin',
  );
  await admin.getByRole('tab', { name: 'Поверхи' }).click();
  await expect(admin.getByRole('textbox', { name: /^Назва закладу$/ })).toHaveValue('Kinderklinik');
  await expect(admin.getByRole('textbox', { name: /^Назва поверху Поверх 1/ })).toHaveValue(
    'Erdgeschoss',
  );

  // Phone width: the editor header stays compact (tabs in one row), full-page screenshots.
  await admin.setViewportSize({ width: 375, height: 800 });
  await admin.getByRole('tab', { name: 'Рядки' }).click();
  const tabTops = await admin
    .getByRole('tab')
    .evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
  expect(new Set(tabTops).size).toBe(1);
  // The editor's own header (back + title + tabs); the app shell above it is shared by all tabs.
  const headerShare = await admin.evaluate(() => {
    const t = document.querySelector('[role="tablist"]')!.getBoundingClientRect();
    const back = [...document.querySelectorAll('main a')].find(
      (a) => a.textContent === '← Усі мови',
    )!;
    const h = back.getBoundingClientRect();
    return (t.bottom - h.top) / window.innerHeight;
  });
  expect(headerShare).toBeLessThan(0.2);
  // Viewport shots (what a phone shows): the top, and scrolled with a field focused above the bar.
  await admin.evaluate(() => window.scrollTo(0, 0));
  await admin.screenshot({ path: `${SHOTS}/languages-editor-strings-375.png` });
  await admin.getByRole('tab', { name: 'Лікарі' }).click();
  await expect(admin.getByRole('table', { name: /Переклади лікарів/ })).toBeVisible();
  const zg = admin.getByRole('textbox', { name: /^ПІБ Згурський/ });
  await zg.focus();
  await zg.fill('Zghurskyi Yurii');
  await admin.screenshot({ path: `${SHOTS}/languages-editor-doctors-375.png` });
  await zg.fill('');
  await admin.getByRole('tab', { name: 'Рядки' }).click();

  // Phone, 409 state: the error block is not part of a sticky bar; the two buttons share a row.
  await admin.setViewportSize({ width: 320, height: 568 });
  await admin.route('**/api/languages/de/strings', (route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'write_conflict', message: 'x' } }),
        })
      : route.continue(),
  );
  await str('cab').fill('Zimmer');
  await admin.getByRole('button', { name: 'Зберегти (змін: 1)' }).click();
  await expect(admin.locator('[data-problem="conflict"]')).toBeVisible();
  const bar = await admin.evaluate(() => {
    const el = document.querySelector<HTMLElement>('[data-save-bar]')!;
    const [save, discard] = [...el.querySelectorAll('button')];
    return {
      position: getComputedStyle(el).position,
      sameRow: save!.getBoundingClientRect().top === discard!.getBoundingClientRect().top,
    };
  });
  expect(bar).toEqual({ position: 'static', sameRow: true });
  await admin.unroute('**/api/languages/de/strings');
  await admin.getByRole('button', { name: 'Скасувати зміни' }).click();
  // Short screen (320 x 480): the bar is not sticky, nothing can be under it.
  await admin.setViewportSize({ width: 320, height: 480 });
  await str('doctor').fill('Fachrichtung!');
  expect(await hiddenUnderBar(admin, str('locale'), 120)).toEqual([]);
  await str('doctor').fill('Fachrichtung');
  await admin.setViewportSize({ width: 1280, height: 800 });
  await expect(admin.getByRole('button', { name: /^Зберегти \(змін/ })).toHaveCount(0);

  // The list counts the work.
  await admin.getByRole('link', { name: '← Усі мови' }).click();
  await expect(admin).toHaveTitle('Мови — МедТабло');
  await expect(row.getByText('6 з', { exact: false }).first()).toBeVisible();
  await expect(row.getByText('Немає перекладів')).toHaveCount(0);

  await admin.setViewportSize({ width: 375, height: 800 });
  const overflow = await admin.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  await admin.screenshot({ path: `${SHOTS}/languages-tab-375.png`, fullPage: true });
  await admin.setViewportSize({ width: 1280, height: 800 });

  // Show it on the board (one save for choice, order and interval) and see the German string.
  const ctx = await browser.newContext({
    locale: 'uk-UA',
    viewport: { width: 1920, height: 1080 },
    reducedMotion: 'reduce',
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

    await admin.getByRole('link', { name: 'Мови' }).click();
    // Mouse clicks next to the sticky save area toggle (the focus protection is keyboard-only).
    await list.getByRole('checkbox', { name: /^English \(en\)/ }).check();
    await list.getByRole('checkbox', { name: /^English \(en\)/ }).uncheck();
    await list.getByRole('checkbox', { name: /^Deutsch \(de\)/ }).check();
    await admin.getByLabel('Змінювати мову кожні (секунд)').fill('10');
    await admin.getByRole('button', { name: 'Зберегти мови' }).click();
    await expect(admin.getByText(/Збережено\. Табло оновиться/).first()).toBeVisible();
    await expect(row.getByText('на табло зараз')).toBeVisible();

    await player.reload();
    // The slot is chosen by the wall clock, so the reloaded board may start in either language.
    await expect(player.getByText(/Іваненко Марія Петрівна|Ivanenko Mariia/)).toBeVisible();
    let found = false;
    for (let i = 0; i < 3 && !found; i++) {
      found = (await player.evaluate(() => document.documentElement.lang)) === 'de';
      if (!found) await player.clock.runFor(10_000);
    }
    expect(found).toBe(true);
    // Longer than one slot: the German one may end right here.
    await expect(player.getByRole('columnheader', { name: 'Fachrichtung' })).toBeVisible({
      timeout: 15_000,
    });
    await expect(player.locator('.stage')).toHaveAttribute('lang', 'de', { timeout: 15_000 });
  } finally {
    await ctx.close();
  }

  // Delete: the safe way out is offered first; then really delete.
  await admin.getByRole('button', { name: 'Видалити мову «Deutsch»' }).click();
  const del = admin.getByRole('alertdialog', { name: 'Видалити мову «Deutsch»?' });
  await expect(del.getByRole('button', { name: 'Скасувати' })).toBeFocused();
  await expect(del).toContainText('рядків інтерфейсу табло: 6');
  await expect(del.getByRole('button')).toHaveText([
    'Скасувати',
    'Прибрати з табло',
    'Видалити назавжди',
  ]);
  await del.getByRole('button', { name: 'Видалити назавжди' }).click();
  await expect(admin.locator('li[data-code="de"]')).toHaveCount(0);
});

test('task 4.3b: editor and viewer see the tab read-only, the server refuses their writes', async ({
  browser,
}) => {
  const d = db();
  try {
    const passwordHash = await argon2.hash(PASSWORD);
    await d.language.create({
      data: {
        organizationId: DEMO_ORG_ID,
        code: 'pl',
        name: 'Polski',
        strings: { doctor: 'Lekarz' },
      },
    });
    for (const role of ['editor', 'viewer'] as const) {
      await d.user.create({
        data: { organizationId: DEMO_ORG_ID, login: `e2e-${role}`, name: role, role, passwordHash },
      });
    }
  } finally {
    await d.$disconnect();
  }

  for (const role of ['editor', 'viewer'] as const) {
    const c = await browser.newContext({ locale: 'uk-UA' });
    const page = await c.newPage();
    try {
      await login(page, `e2e-${role}`, PASSWORD, role === 'viewer' ? 'Екрани' : 'Розклад');
      await page.getByRole('link', { name: 'Мови' }).click();
      await expect(page.getByText(/Переглядати переклади можна/)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Додати мову' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: /Видалити мову/ })).toHaveCount(0);
      await expect(page.getByRole('checkbox')).toHaveCount(0);
      expect(await axe(page)).toEqual([]);

      await page.getByRole('link', { name: /Редагувати переклади: Polski/ }).click();
      await expect(page.getByRole('heading', { name: 'Переклади: Polski (pl)' })).toBeVisible();
      // strings: read-only for both
      await expect(page.getByText('Lekarz')).toBeVisible();
      await expect(page.locator('input[data-key]')).toHaveCount(0);
      await expect(page.getByRole('button', { name: /^Зберегти/ })).toHaveCount(0);

      await page.getByRole('tab', { name: 'Лікарі' }).click();
      await expect(page.getByRole('table', { name: /Переклади лікарів/ })).toBeVisible();
      const editable = role === 'editor';
      await expect(page.getByRole('textbox', { name: /^ПІБ Іваненко/ })).toHaveCount(
        editable ? 1 : 0,
      );

      await page.getByRole('tab', { name: 'Поверхи' }).click();
      await expect(page.getByRole('table', { name: /Переклади поверхів/ })).toBeVisible();
      await expect(page.getByRole('textbox', { name: /^Назва закладу$/ })).toHaveCount(0);
      await expect(page.getByRole('textbox', { name: /^Назва поверху Поверх 1/ })).toHaveCount(
        editable ? 1 : 0,
      );
      expect(await axe(page)).toEqual([]);

      const statuses = await page.evaluate(async () => {
        const send = async (url: string, body: unknown) =>
          (
            await fetch(url, {
              method: 'PATCH',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body),
            })
          ).status;
        return {
          strings: await send('/api/languages/pl/strings', { strings: { name: 'X' } }),
          org: await send('/api/languages/pl/translations', { organization: { name: 'X' } }),
          rename: await send('/api/languages/pl', { name: 'X' }),
        };
      });
      expect(statuses).toEqual({ strings: 403, org: 403, rename: 403 });
    } finally {
      await c.close();
    }
  }
});

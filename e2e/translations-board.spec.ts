import { expect, test, type Page } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { DEMO_ORG_ID } from '../apps/server/src/seed.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';
import { loginGate } from './support/login-gate.js';

// Task 4.3d: translations written in the admin reach the board; untranslated fields stay Ukrainian.
test.use({ trace: 'off' }); // manual contexts + retained trace raced on the artifacts folder

const cabinetUrl = () => process.env.E2E_CABINET_URL!;
const playerUrl = () => process.env.E2E_PLAYER_URL!;
const SHOTS = 'docs/screenshots/i18n';
const db = () => createPrisma(process.env.E2E_DATABASE_URL!);

async function clean(d: ReturnType<typeof db>) {
  await d.doctor.deleteMany({ where: { organizationId: DEMO_ORG_ID } });
  await d.language.deleteMany({ where: { organizationId: DEMO_ORG_ID, code: 'de' } });
  await d.settings.updateMany({
    where: { organizationId: DEMO_ORG_ID },
    data: { langRotation: { langs: ['uk'], seconds: 15 } },
  });
  await d.floor.updateMany({
    where: { organizationId: DEMO_ORG_ID },
    data: { translations: {} },
  });
  await d.organization.update({ where: { id: DEMO_ORG_ID }, data: { translations: {} } });
}

test.beforeAll(async () => {
  const d = db();
  try {
    await clean(d);
    const floor = await d.floor.findFirstOrThrow({
      where: { organizationId: DEMO_ORG_ID, number: 1 },
    });
    await d.floor.update({ where: { id: floor.id }, data: { name: 'Терапія' } });
    await d.doctor.createMany({
      data: [
        ['Терапевт', 'Іваненко Марія Петрівна', '101', 'Прийом за записом'],
        ['Хірург', 'Згурський Юрій Андрійович', '103', ''],
      ].map(([spec, name, cabinet, note], i) => ({
        organizationId: DEMO_ORG_ID,
        floorId: floor.id,
        spec: spec!,
        name: name!,
        cabinet: cabinet!,
        note: note!,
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
    // The floor name set for this spec must not leak either.
    await d.floor.updateMany({ where: { organizationId: DEMO_ORG_ID }, data: { name: '' } });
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
  await dialog.getByLabel('Назва екрана').fill('Переклади e2e');
  const select = dialog.getByLabel('Поверх');
  const value = await select.locator('option', { hasText: /^Поверх 1\b/ }).getAttribute('value');
  await select.selectOption(value!);
  await dialog.getByRole('button', { name: 'Підключити', exact: true }).click();
  await expect(dialog).toBeHidden();
}

const lang = (el: ReturnType<Page['locator']>) =>
  el.evaluate((e) => e.closest('[lang]')?.getAttribute('lang'));

test('task 4.3d: German doctor, floor and organization texts reach the board, the rest falls back to Ukrainian per field', async ({
  page: admin,
  browser,
}) => {
  test.slow(); // waits for real language slots
  await admin.setViewportSize({ width: 1280, height: 800 });
  await admin.goto(cabinetUrl());
  // The login route allows 10 attempts a minute per IP and the whole suite shares the address:
  // in a full run the neighbouring specs may have used the budget up, so wait out a 429 and retry.
  const heading = admin.getByRole('heading', { level: 1, name: 'Розклад' });
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await admin.getByLabel('Логін').fill(ADMIN_LOGIN);
    await admin.getByLabel('Пароль').fill(ADMIN_PASSWORD);
    await loginGate();
    await admin.getByRole('button', { name: 'Увійти' }).click();
    const throttled = admin.getByText('Забагато запитів');
    await expect(heading.or(throttled)).toBeVisible();
    if (await heading.isVisible()) break;
    await admin.waitForTimeout(20_000);
  }
  await expect(heading).toBeVisible();

  // Create "de" and translate: Ivanenko's specialty and name, floor 1's name, the organization name.
  await admin.getByRole('link', { name: 'Мови' }).click();
  await admin.getByRole('button', { name: 'Додати мову' }).click();
  const dialog = admin.getByRole('dialog', { name: 'Нова мова' });
  await dialog.getByLabel('Код мови').fill('de');
  await dialog.getByLabel('Назва мови').fill('Deutsch');
  await dialog.getByLabel('Назва мови').press('Enter');
  await expect(dialog).toBeHidden();
  await admin
    .locator('li[data-code="de"]')
    .getByRole('link', { name: /Редагувати/ })
    .click();
  await admin.getByRole('tab', { name: 'Лікарі' }).click();
  await admin.getByRole('textbox', { name: /^Спеціальність Іваненко/ }).fill('Internistin');
  await admin.getByRole('textbox', { name: /^ПІБ Іваненко/ }).fill('Ivanenko Mariia');
  await admin.getByRole('button', { name: 'Зберегти (змін: 2)' }).click();
  await expect(admin.getByText(/Змінено лікарів: 1/).first()).toBeVisible();
  await admin.getByRole('tab', { name: 'Поверхи' }).click();
  await admin.getByRole('textbox', { name: /^Назва закладу$/ }).fill('Kinderklinik');
  await admin.getByRole('textbox', { name: /^Назва поверху Поверх 1/ }).fill('Innere Medizin');
  await admin.getByRole('button', { name: /^Зберегти/ }).click();
  await expect(admin.getByText(/Змінено записів: 2/).first()).toBeVisible();

  // A floor 1 board. The language slot follows server time, so a faked page clock cannot hold it:
  // each check below waits for the slot to BEGIN and then has its whole 10 s.
  const ctx = await browser.newContext({
    locale: 'uk-UA',
    viewport: { width: 1920, height: 1080 },
    reducedMotion: 'reduce',
  });
  const player = await ctx.newPage();
  try {
    await player.goto(playerUrl());
    const label = await player.locator('.pair-code').getAttribute('aria-label');
    const code = (label ?? '').replace(/\s/g, '');
    expect(code).toMatch(/^\d{6}$/);
    await pair(admin, code);
    await expect(player.getByText('Іваненко Марія Петрівна')).toBeVisible();

    // Put de into the rotation (uk, de; 10 s).
    await admin.getByRole('link', { name: 'Мови' }).click();
    const list = admin.getByRole('group', { name: 'Які мови показувати' });
    await list.getByRole('checkbox', { name: /Deutsch/ }).check();
    await admin.getByLabel('Змінювати мову кожні (секунд)').fill('10');
    await admin.getByRole('button', { name: 'Зберегти мови' }).click();
    await expect(admin.getByText(/Збережено\. Табло оновиться/).first()).toBeVisible();
    await player.reload();
    // A German slot may be on screen first: allow it to pass.
    await expect(player.getByText('Іваненко Марія Петрівна')).toBeVisible({ timeout: 15_000 });
    await expect(player.getByRole('heading', { level: 1 })).toHaveText(/./);

    const htmlLang = () => player.evaluate(() => document.documentElement.lang);
    const freshSlot = async (code: string) => {
      const poll = { timeout: 25_000, intervals: [100] };
      await expect.poll(htmlLang, poll).not.toBe(code);
      await expect.poll(htmlLang, poll).toBe(code);
    };
    await freshSlot('uk');
    await expect(player.getByText('Іваненко Марія Петрівна')).toBeVisible();
    await expect(player.getByRole('heading', { level: 1 })).not.toHaveText('Kinderklinik');
    await player.screenshot({ path: `${SHOTS}/board-translations-uk.png` });

    await freshSlot('de');
    // Translated fields.
    const spec = player.locator('tbody tr').first().locator('th[scope=row]');
    await expect(spec).toHaveText('Internistin');
    expect(await lang(spec)).toBe('de');
    const ivan = player.getByText('Ivanenko Mariia');
    await expect(ivan).toBeVisible();
    expect(await lang(ivan)).toBe('de');
    await expect(player.getByRole('heading', { level: 1 })).toHaveText('Kinderklinik');
    await expect(player.locator('.sub')).toContainText('Innere Medizin');
    // Fields without a German text stay Ukrainian, marked lang="uk" (per field, not per row).
    const note = player.getByText('Прийом за записом');
    await expect(note).toBeVisible();
    expect(await lang(note)).toBe('uk');
    const zg = player.getByText('Згурський Юрій Андрійович');
    await expect(zg).toBeVisible();
    expect(await lang(zg)).toBe('uk');
    expect(await lang(player.getByText('Хірург'))).toBe('uk');
    // The frame did not jump.
    const fits = await player.evaluate(() => {
      const s = document.querySelector('.stage')!.getBoundingClientRect();
      const p = document.querySelector('.pager')!.getBoundingClientRect();
      return p.bottom <= s.bottom + 1 && p.right <= s.right + 1;
    });
    expect(fits).toBe(true);
    await player.screenshot({ path: `${SHOTS}/board-translations-de.png` });

    // Back to Ukrainian a slot later: base texts again.
    await freshSlot('uk');
    await expect(player.getByText('Іваненко Марія Петрівна')).toBeVisible();
  } finally {
    await ctx.close();
  }
});

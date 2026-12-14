import AxeBuilder from '@axe-core/playwright';
import argon2 from 'argon2';
import { expect, test, type Page } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { DEMO_ORG_ID } from '../apps/server/src/seed.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';
import { loginGate } from './support/login-gate.js';

// Task 4.4: "Транслітерувати всіх" in the doctors tab of the language editor, through the real UI.
test.use({ trace: 'off' }); // manual contexts + retained trace raced on the artifacts folder

const cabinetUrl = () => process.env.E2E_CABINET_URL!;
const playerUrl = () => process.env.E2E_PLAYER_URL!;
const SHOTS = 'docs/screenshots/i18n';
const db = () => createPrisma(process.env.E2E_DATABASE_URL!);

async function clean(d: ReturnType<typeof db>) {
  await d.user.deleteMany({ where: { login: { in: ['e2e-tr-editor', 'e2e-tr-viewer'] } } });
  await d.doctor.deleteMany({ where: { organizationId: DEMO_ORG_ID } });
  await d.settings.updateMany({
    where: { organizationId: DEMO_ORG_ID },
    data: { langRotation: { langs: ['uk'], seconds: 15 } },
  });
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
        ['Терапевт', 'Уварова Оксана Олексіївна', '101', {}],
        ['Хірург', 'Згурський Юрій Андрійович', '103', {}],
        ['Окуліст', 'Щербина Юлія Ярославівна', '105', { en: { name: 'Julia Shcherbyna' } }],
      ].map(([spec, name, cabinet, translations], i) => ({
        organizationId: DEMO_ORG_ID,
        floorId: floor.id,
        spec: spec as string,
        name: name as string,
        cabinet: cabinet as string,
        translations: translations as object,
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

async function login(page: Page, who = ADMIN_LOGIN, password = ADMIN_PASSWORD, first = 'Розклад') {
  await page.goto(cabinetUrl());
  // 10 logins a minute per IP are shared by the suite: wait out a 429 and retry.
  const heading = page.getByRole('heading', { level: 1, name: first });
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await page.getByLabel('Логін').fill(who);
    await page.getByLabel('Пароль').fill(password);
    await loginGate();
    await page.getByRole('button', { name: 'Увійти' }).click();
    const throttled = page.getByText('Забагато запитів');
    await expect(heading.or(throttled)).toBeVisible();
    if (await heading.isVisible()) break;
    await page.waitForTimeout(20_000);
  }
  await expect(heading).toBeVisible();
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
  await dialog.getByLabel('Назва екрана').fill('Транслітерація e2e');
  const select = dialog.getByLabel('Поверх');
  const value = await select.locator('option', { hasText: /^Поверх 1\b/ }).getAttribute('value');
  await select.selectOption(value!);
  await dialog.getByRole('button', { name: 'Підключити', exact: true }).click();
  await expect(dialog).toBeHidden();
}

test('task 4.4: "Транслітерувати всіх" fills the empty English names, saves on demand, and the board shows them', async ({
  page: admin,
  browser,
}) => {
  await admin.setViewportSize({ width: 1280, height: 900 });
  await login(admin);
  await admin.getByRole('link', { name: 'Мови' }).click();
  await admin
    .locator('li[data-code="en"]')
    .getByRole('link', { name: /Редагувати/ })
    .click();
  await admin.getByRole('tab', { name: 'Лікарі' }).click();
  const name = (who: string) => admin.getByRole('textbox', { name: new RegExp(`^ПІБ ${who}`) });
  await expect(name('Уварова')).toHaveValue('');
  await expect(name('Щербина')).toHaveValue('Julia Shcherbyna');

  const button = admin.getByRole('button', { name: 'Транслітерувати всіх' });
  await expect(button).toBeVisible();
  expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expect(admin.getByText(/Латиницею за постановою КМУ № 55/)).toBeVisible();

  // Keyboard: Enter asks, the focus moves to "Заповнити", Enter fills.
  await button.focus();
  await admin.keyboard.press('Enter');
  await expect(admin.getByText('Буде заповнено 2 з 3', { exact: false })).toBeVisible();
  const apply = admin.getByRole('button', { name: 'Заповнити' });
  await expect(apply).toBeFocused();
  await admin.screenshot({ path: `${SHOTS}/translit-confirm-1280.png` });
  expect(await axe(admin)).toEqual([]);
  await admin.keyboard.press('Enter');

  await expect(name('Уварова')).toHaveValue('Uvarova Oksana Oleksiivna');
  await expect(name('Згурський')).toHaveValue('Zghurskyi Yurii Andriiovych');
  await expect(name('Щербина')).toHaveValue('Julia Shcherbyna'); // never overwritten
  await expect(
    admin.getByText('Заповнено 2, пропущено 1. Перегляньте й натисніть «Зберегти».').first(),
  ).toBeVisible();
  await expect(button).toBeFocused();
  // Specialty and note stay empty: the button touches only the name.
  await expect(admin.getByRole('textbox', { name: /^Спеціальність Уварова/ })).toHaveValue('');
  await expect(admin.getByRole('button', { name: 'Зберегти (змін: 2)' })).toBeVisible();
  await expect(button).toHaveAttribute('aria-disabled', 'true'); // nothing left to fill
  await expect(admin.getByText('Нічого заповнювати: усі ПІБ уже мають переклад.')).toBeVisible();
  expect(await axe(admin)).toEqual([]);
  await admin.screenshot({ path: `${SHOTS}/translit-filled-1280.png` });

  // Nothing is saved until Save: a reload shows empty names again.
  await admin.reload();
  await admin.getByRole('tab', { name: 'Лікарі' }).click();
  await expect(name('Уварова')).toHaveValue('');

  await button.click();
  await admin.getByRole('button', { name: 'Заповнити' }).click();
  await admin.getByRole('button', { name: 'Зберегти (змін: 2)' }).click();
  await expect(admin.getByText(/Змінено лікарів: 2/).first()).toBeVisible();
  await admin.reload();
  await admin.getByRole('tab', { name: 'Лікарі' }).click();
  await expect(name('Уварова')).toHaveValue('Uvarova Oksana Oleksiivna');
  await expect(name('Згурський')).toHaveValue('Zghurskyi Yurii Andriiovych');

  // The board: English slot shows the transliterated names (fake clock, as in translations-board).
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
    await expect(player.getByText('Уварова Оксана Олексіївна')).toBeVisible();

    await admin.getByRole('link', { name: 'Мови' }).click();
    const list = admin.getByRole('group', { name: 'Які мови показувати' });
    await list.getByRole('checkbox', { name: /English/ }).check();
    await admin.getByLabel('Змінювати мову кожні (секунд)').fill('10');
    await admin.getByRole('button', { name: 'Зберегти мови' }).click();
    await expect(admin.getByText(/Збережено\. Табло оновиться/).first()).toBeVisible();
    await player.reload();
    const htmlLang = () => player.evaluate(() => document.documentElement.lang);
    await expect(player.getByText('Уварова Оксана Олексіївна')).toBeVisible();
    if ((await htmlLang()) !== 'uk') await player.clock.runFor(10_000);
    await expect.poll(htmlLang).toBe('uk');
    await player.clock.runFor(10_000);
    await expect.poll(htmlLang).toBe('en');
    await expect(player.getByText('Uvarova Oksana Oleksiivna')).toBeVisible();
    await expect(player.getByText('Zghurskyi Yurii Andriiovych')).toBeVisible();
    await expect(player.getByText('Julia Shcherbyna')).toBeVisible();
    await player.screenshot({ path: `${SHOTS}/board-translit-en.png` });
  } finally {
    await ctx.close();
  }
});

const ROLE_PASSWORD = 'e2e-Role-Password-12345';

test('task 4.4: an editor fills and saves, a viewer has no button, an over-long name is skipped and reported', async ({
  browser,
}) => {
  const d = db();
  try {
    await clean(d);
    const floor = await d.floor.findFirstOrThrow({
      where: { organizationId: DEMO_ORG_ID, number: 1 },
    });
    await d.doctor.createMany({
      data: [
        ['Терапевт', 'Іваненко Марія Петрівна', '101'],
        ['Хірург', 'Щ'.repeat(60), '103'], // 240 Latin letters: over the 160 limit of the field
      ].map(([spec, name, cabinet], i) => ({
        organizationId: DEMO_ORG_ID,
        floorId: floor.id,
        spec: spec!,
        name: name!,
        cabinet: cabinet!,
        hours: ['08:00–14:00', '', '', '', ''],
        sortOrder: i,
      })),
    });
    const passwordHash = await argon2.hash(ROLE_PASSWORD);
    for (const role of ['editor', 'viewer'] as const) {
      await d.user.create({
        data: {
          organizationId: DEMO_ORG_ID,
          login: `e2e-tr-${role}`,
          name: role,
          role,
          passwordHash,
        },
      });
    }
  } finally {
    await d.$disconnect();
  }

  const open = async (page: Page) => {
    await page.getByRole('link', { name: 'Мови' }).click();
    await page
      .locator('li[data-code="en"]')
      .getByRole('link', { name: /Редагувати/ })
      .click();
    await page.getByRole('tab', { name: 'Лікарі' }).click();
  };

  const ec = await browser.newContext({ locale: 'uk-UA', viewport: { width: 1280, height: 900 } });
  const editor = await ec.newPage();
  try {
    await login(editor, 'e2e-tr-editor', ROLE_PASSWORD);
    await open(editor);
    const button = editor.getByRole('button', { name: 'Транслітерувати всіх' });
    await expect(button).toBeVisible();
    await button.click();
    await expect(editor.getByText(/Буде заповнено 1 з 2/)).toBeVisible();
    await expect(editor.getByText(/Задовгих для поля, їх буде пропущено: 1/)).toBeVisible();
    await editor.getByRole('button', { name: 'Заповнити' }).click();
    await expect(
      editor.getByText(/Заповнено 1, пропущено 1, з них задовгих: 1/).first(),
    ).toBeVisible();
    await expect(editor.getByRole('textbox', { name: /^ПІБ Іваненко/ })).toHaveValue(
      'Ivanenko Mariia Petrivna',
    );
    expect(await axe(editor)).toEqual([]);
    // The long name did not block the save.
    await editor.getByRole('button', { name: 'Зберегти (змін: 1)' }).click();
    await expect(editor.getByText(/Змінено лікарів: 1/).first()).toBeVisible();
    await editor.screenshot({ path: `${SHOTS}/translit-too-long-1280.png` });
  } finally {
    await ec.close();
  }

  const vc = await browser.newContext({ locale: 'uk-UA' });
  const viewer = await vc.newPage();
  try {
    await login(viewer, 'e2e-tr-viewer', ROLE_PASSWORD, 'Екрани');
    await open(viewer);
    await expect(viewer.getByText(/лише для перегляду/)).toBeVisible();
    await expect(viewer.getByRole('button', { name: 'Транслітерувати всіх' })).toHaveCount(0);
  } finally {
    await vc.close();
  }
});

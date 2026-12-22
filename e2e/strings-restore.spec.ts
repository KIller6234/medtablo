import { expect, test, type Page } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { DEMO_ORG_ID } from '../apps/server/src/seed.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';
import { loginGate } from './support/login-gate.js';

// P5.5: an override of a built-in language (en) is marked "changed against the file" and one click
// returns the string to the file; the board shows the file text again.
test.use({ trace: 'off' });

const SHOTS = 'docs/screenshots/i18n';
const db = () => createPrisma(process.env.E2E_DATABASE_URL!);

async function clean() {
  const d = db();
  try {
    await d.language.updateMany({
      where: { organizationId: DEMO_ORG_ID, code: 'en' },
      data: { strings: {} },
    });
    await d.settings.updateMany({
      where: { organizationId: DEMO_ORG_ID },
      data: { langRotation: { langs: ['uk'], seconds: 15 } },
    });
  } finally {
    await d.$disconnect();
  }
}

test.beforeAll(async () => {
  await clean();
  const d = db();
  try {
    await d.language.upsert({
      where: { organizationId_code: { organizationId: DEMO_ORG_ID, code: 'en' } },
      update: { enabled: true },
      create: {
        organizationId: DEMO_ORG_ID,
        code: 'en',
        name: 'English',
        builtin: true,
        enabled: true,
        strings: {},
      },
    });
    await d.settings.updateMany({
      where: { organizationId: DEMO_ORG_ID },
      data: { langRotation: { langs: ['en'], seconds: 15 } },
    });
  } finally {
    await d.$disconnect();
  }
});
test.afterAll(clean);

async function login(page: Page) {
  await page.goto(process.env.E2E_CABINET_URL!);
  await page.getByLabel('Логін').fill(ADMIN_LOGIN);
  await page.getByLabel('Пароль').fill(ADMIN_PASSWORD);
  await loginGate();
  await page.getByRole('button', { name: 'Увійти' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Розклад' })).toBeVisible();
}

test('P5.5: change an English string, see the mark, return it to the file, the board follows', async ({
  page: admin,
  browser,
}) => {
  await admin.setViewportSize({ width: 1280, height: 800 });
  await login(admin);
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const player = await ctx.newPage();
  try {
    await player.goto(process.env.E2E_PLAYER_URL!);
    const label = await player.locator('.pair-code').getAttribute('aria-label');
    const code = (label ?? '').replace(/\s/g, '');
    await admin.getByRole('link', { name: 'Екрани' }).click();
    await admin.getByRole('button', { name: 'Підключити екран' }).click();
    const dialog = admin.getByRole('dialog', { name: 'Підключення екрана' });
    await dialog.getByLabel('Код з екрана').fill(code);
    await dialog.getByRole('button', { name: 'Далі' }).click();
    await dialog.getByLabel('Назва екрана').fill('Рядки до файлу e2e');
    const select = dialog.getByLabel('Поверх');
    const value = await select.locator('option', { hasText: /^Поверх 1\b/ }).getAttribute('value');
    await select.selectOption(value!);
    await dialog.getByRole('button', { name: 'Підключити', exact: true }).click();
    await expect(dialog).toBeHidden();

    await admin.getByRole('link', { name: 'Мови' }).click();
    await admin
      .locator('li[data-code="en"]')
      .getByRole('link', { name: /Редагувати/ })
      .click();
    const emptyField = admin.locator('input[data-key="empty"]');
    await expect(emptyField).toHaveValue('No schedule yet');
    await emptyField.fill('Nothing planned');
    await admin.getByRole('button', { name: /^Зберегти/ }).click();
    await expect(admin.getByText(/Збережено\. Змінено рядків: 1/).first()).toBeVisible();
    await expect(admin.getByText('змінено відносно файлу')).toHaveCount(1);
    await player.reload();
    await expect(player.getByText('Nothing planned')).toBeVisible({
      timeout: 15_000,
    });
    await admin.screenshot({ path: `${SHOTS}/strings-restore-changed-1280.png` });

    // Narrow window with a long German-like text: nothing is cut off, no sideways scroll.
    await admin.setViewportSize({ width: 375, height: 800 });
    await emptyField.fill(
      'Heute ist leider kein Sprechstundenplan vorhanden, bitte später erneut nachsehen',
    );
    await emptyField.scrollIntoViewIfNeeded();
    const overflow = await admin.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    const mark = admin.getByText('змінено відносно файлу');
    const box = await mark.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(375);
    await admin.screenshot({ path: `${SHOTS}/strings-restore-changed-375.png` });
    await emptyField.fill('Nothing planned');
    await admin.setViewportSize({ width: 1280, height: 800 });

    // Keyboard: the row action is reachable, focus lands on the row's field afterwards.
    const back = admin.getByRole('button', { name: 'Повернути до файлу: empty' });
    await back.focus();
    await admin.keyboard.press('Enter');
    await expect(emptyField).toBeFocused();
    await expect(admin.getByText('З файлу: No schedule yet')).toBeVisible();
    await admin.screenshot({ path: `${SHOTS}/strings-restore-reverted-1280.png` });
    await admin.getByRole('button', { name: /^Зберегти/ }).click();
    await expect(admin.getByText('змінено відносно файлу')).toHaveCount(0);
    await expect(emptyField).toHaveValue('No schedule yet');
    await player.reload();
    await expect(player.getByText('No schedule yet')).toBeVisible({
      timeout: 15_000,
    });

    // The whole language: asks first, the safe button has the focus.
    await expect(
      admin.getByRole('button', { name: 'Повернути всю мову до файлів' }),
    ).toHaveAttribute('aria-disabled', 'true');
  } finally {
    await ctx.close();
  }
});

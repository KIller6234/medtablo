// СА-12 (ADR 0048): the owner fills the requisites and a secret in the superadmin; the page says only
// "Задано", the secret is sealed in the database and in no answer; a manager only looks.
//
// Run: LD_LIBRARY_PATH=$HOME/pwlibs/root/usr/lib/x86_64-linux-gnu npx playwright test --project=chromium e2e/platform-settings.spec.ts
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { createStaff, signInToClients } from './support/platform-session.js';
import { stepUpViaApi } from './support/step-up.js';

const shots = path.resolve(import.meta.dirname, '..', 'docs', 'screenshots');
const RUN = Date.now().toString(36);
const OWNER = `settings-owner-${RUN}@platform.example`;
const MANAGER = `settings-manager-${RUN}@platform.example`;
const SECRET = `smtp-pass-${RUN}-Zq9!`;

const withDb = async <T>(work: (db: ReturnType<typeof createPrisma>) => Promise<T>): Promise<T> => {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    return await work(db);
  } finally {
    await db.$disconnect();
  }
};

const serious = async (page: Page) => {
  const axe = await new AxeBuilder({ page }).analyze();
  return axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
};

const openSettings = async (page: Page) => {
  await page.getByRole('navigation').getByRole('link', { name: 'Налаштування' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Налаштування' })).toBeFocused();
};

test.afterAll(async () => {
  await withDb((db) => db.platformSetting.deleteMany());
});

test('the owner saves requisites and a secret; only "Задано" is ever shown; a manager only looks', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  await withDb((db) => db.platformSetting.deleteMany());
  const ownerSecret = createStaff(OWNER, 'owner');
  const context = await browser.newContext({ locale: 'uk-UA' });
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 1000 });
  await signInToClients(page, OWNER, ownerSecret);
  await openSettings(page);
  await expect(page.getByRole('region', { name: 'Реквізити продавця' })).toBeVisible();
  await expect(page.getByText('Не задано').first()).toBeVisible();
  await stepUpViaApi(page, ownerSecret);

  // The open group: a bad IBAN is stopped on the page, a good one is saved with a reason.
  const seller = page.getByRole('region', { name: 'Реквізити продавця' });
  await seller.getByLabel('Назва').fill('ТОВ «Тест»');
  await seller.getByLabel('IBAN').fill('UA00');
  await seller.getByRole('button', { name: 'Зберегти групу' }).click();
  await expect(seller.getByLabel('IBAN')).toHaveAttribute('aria-invalid', 'true');
  await expect(seller.getByLabel('IBAN')).toBeFocused();
  await seller.getByLabel('IBAN').fill('UA21 3223 1300 0002 6007 2335 6600 1');
  await seller.getByRole('button', { name: 'Зберегти групу' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox').fill('Реквізити з договору');
  await dialog.getByRole('button', { name: 'Зберегти' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Збережено.' })).toBeVisible();
  await expect(seller.getByLabel('IBAN')).toHaveValue('UA213223130000026007233566001');

  // A secret, by keyboard: the field is empty and hidden, the value never comes back.
  const mail = page.getByRole('region', { name: 'Пошта' });
  const change = mail.getByRole('button', { name: 'Змінити: Пароль пошти' });
  await change.focus();
  await page.keyboard.press('Enter');
  const secretDialog = page.getByRole('dialog');
  const field = secretDialog.getByLabel('Нове значення');
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute('type', 'password');
  await expect(field).toHaveValue('');
  await field.fill(SECRET);
  await secretDialog.getByLabel('Причина').fill('Новий пароль поштової скриньки');
  await page.screenshot({ path: path.join(shots, 'platform-settings-secret-dialog.png') });
  await secretDialog.getByRole('button', { name: 'Зберегти' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Секрет збережено.' })).toBeVisible();
  await expect(mail.getByText('Задано', { exact: true })).toBeVisible();
  await expect(change).toBeFocused();
  expect(await page.content()).not.toContain(SECRET);

  const listed = await page.evaluate(async () => {
    const res = await fetch('/api/platform/settings');
    return { status: res.status, text: await res.text() };
  });
  expect(listed.status).toBe(200);
  expect(listed.text).not.toContain(SECRET);
  expect(listed.text).toContain('"key":"mail.password"');
  const stored = await withDb((db) =>
    db.platformSetting.findUniqueOrThrow({ where: { key: 'mail.password' } }),
  );
  expect(stored.value).toMatch(/^s1\./);
  expect(stored.value).not.toContain(SECRET);

  await page.screenshot({ path: path.join(shots, 'platform-settings.png'), fullPage: true });
  expect(await serious(page)).toEqual([]);

  // Esc gives up and the focus returns to the button.
  await mail.getByRole('button', { name: 'Видалити: Пароль пошти' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(mail.getByRole('button', { name: 'Видалити: Пароль пошти' })).toBeFocused();

  // The journal row names the key and not the value.
  const rows = await withDb((db) =>
    db.auditLog.findMany({ where: { entity: 'platform_setting', actor: OWNER } }),
  );
  expect(rows.map((r) => r.action)).toContain('setting.set');
  expect(JSON.stringify(rows)).not.toContain(SECRET);

  // A manager sees the state and has no controls.
  const managerSecret = createStaff(MANAGER, 'manager');
  const managerContext = await browser.newContext({ locale: 'uk-UA' });
  const manager = await managerContext.newPage();
  await manager.setViewportSize({ width: 1280, height: 900 });
  await signInToClients(manager, MANAGER, managerSecret);
  await openSettings(manager);
  await expect(
    manager.getByRole('region', { name: 'Пошта' }).getByText('Задано', { exact: true }),
  ).toBeVisible();
  await expect(manager.getByRole('button', { name: /Змінити|Видалити|Зберегти/ })).toHaveCount(0);
  await expect(manager.getByText(/лише власник/)).toBeVisible();
  const refused = await manager.evaluate(async () => {
    const res = await fetch('/api/platform/settings/mail.password', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'x' }),
    });
    return res.status;
  });
  expect(refused).toBe(403);
  await manager.screenshot({
    path: path.join(shots, 'platform-settings-manager.png'),
    fullPage: true,
  });
});

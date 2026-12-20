// КК-6 (ADR 0041): an administrator limits an editor to one branch (from the keyboard, on a phone
// width); the editor then sees only that branch.
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { loginGate } from './support/login-gate.js';
import {
  createSecondOrg,
  ORG2_LOGIN,
  ORG2_PASSWORD,
  type SecondOrg,
} from './support/second-org.js';

const shots = path.resolve(import.meta.dirname, '..', 'docs', 'screenshots');
const cabinetUrl = () => process.env.E2E_CABINET_URL!;
const RUN = Date.now().toString(36);
const SUFFIX = `_kk6${RUN}`;
const FIRST = 'Головна філія';
const SECOND = 'Амбулаторія сімейної медицини на вулиці Незалежності, будинок 125, корпус Б';

let org: SecondOrg;
const withDb = async <T>(fn: (db: ReturnType<typeof createPrisma>) => Promise<T>) => {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    return await fn(db);
  } finally {
    await db.$disconnect();
  }
};

test.beforeAll(async () => {
  org = await createSecondOrg(9, SUFFIX);
  await withDb(async (db) => {
    const first = await db.branch.create({ data: { organizationId: org.id, name: FIRST } });
    await new Promise((r) => setTimeout(r, 10));
    const second = await db.branch.create({ data: { organizationId: org.id, name: SECOND } });
    await db.floor.updateMany({
      where: { organizationId: org.id },
      data: { branchId: first.id },
    });
    await db.floor.create({
      data: { organizationId: org.id, number: 2, name: 'Другий', branchId: second.id },
    });
  });
});
test.afterAll(async () => {
  // The journal keeps rows of this organization, so only the branch data goes.
  await withDb(async (db) => {
    await db.floor.deleteMany({ where: { organizationId: org.id } });
    await db.branch.deleteMany({ where: { organizationId: org.id } });
  }).then(() => org.remove());
});

async function signIn(page: Page, login: string, password: string) {
  await page.goto(cabinetUrl());
  await page.getByLabel('Логін').fill(login);
  await page.getByLabel('Пароль').fill(password);
  await loginGate();
  await page.getByLabel('Пароль').press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Розклад' })).toBeVisible();
}

test('an editor limited to one branch sees only that branch', async ({ page, browser }) => {
  const login = `kk6editor${RUN}`;
  const password = 'e2e-Editor-Password-12345';
  await page.setViewportSize({ width: 375, height: 720 });
  await signIn(page, `${ORG2_LOGIN}${SUFFIX}`, ORG2_PASSWORD);
  await page.getByRole('button', { name: 'Меню' }).click();
  await page.getByRole('link', { name: 'Користувачі' }).click();
  await page.getByRole('button', { name: 'Додати користувача' }).click();
  const dialog = page.getByRole('dialog', { name: 'Новий користувач' });
  await dialog.getByLabel('Логін').fill(login);
  await dialog.getByRole('combobox', { name: 'Роль' }).selectOption('editor');
  await dialog.getByRole('checkbox', { name: SECOND }).focus();
  await page.keyboard.press('Space');
  await expect(dialog.getByRole('checkbox', { name: SECOND })).toBeChecked();
  await dialog.getByLabel('Пароль', { exact: true }).fill(password);
  await dialog.getByLabel('Пароль ще раз').fill(password);
  expect((await new AxeBuilder({ page }).include('[role=dialog]').analyze()).violations).toEqual(
    [],
  );
  await page.screenshot({ path: path.join(shots, 'kk6-user-branches-dialog-375.png') });
  await dialog.getByRole('button', { name: 'Додати' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(`Доступ до філій: ${SECOND}`)).toBeVisible();
  const overflow = () =>
    page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(await overflow()).toBeLessThanOrEqual(0);
  await page.screenshot({ path: path.join(shots, 'kk6-users-375.png'), fullPage: true });

  const context = await browser.newContext({ locale: 'uk-UA' });
  try {
    const editor = await context.newPage();
    await signIn(editor, login, password);
    await editor.getByRole('link', { name: 'Поверхи' }).click();
    await expect(editor.getByRole('cell', { name: 'Другий', exact: true })).toBeVisible();
    await expect(editor.getByRole('row')).toHaveCount(2); // the head and the one own floor
    // One branch to choose from: no picker in the header.
    await expect(editor.getByRole('group', { name: 'Продукт і філія' })).toHaveCount(0);
    // The API itself refuses the other branch, not only the page.
    const floors = await editor.request.get(`${new URL(cabinetUrl()).origin}/api/floors?scope=all`);
    expect(((await floors.json()) as { items: { number: number }[] }).items).toHaveLength(1);

    // What shows on every screen is view-only for this account.
    await editor.getByRole('link', { name: 'Вигляд' }).click();
    await expect(editor.getByText(/тут його можна лише переглядати/)).toBeVisible();
    await expect(editor.getByRole('button', { name: 'Зберегти рядок' })).toHaveCount(0);
    await editor.getByRole('link', { name: 'Тривоги' }).click();
    await expect(editor.getByRole('button', { name: 'Тест червоний' })).toBeDisabled();
    await expect(editor.getByText(/Запустити його може адміністратор/)).toBeVisible();
    await editor.getByText(/Запустити його може адміністратор/).scrollIntoViewIfNeeded();
    await editor.screenshot({ path: path.join(shots, 'kk6-limited-editor-alerts.png') });
  } finally {
    await context.close();
  }
});

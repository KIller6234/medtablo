import { expect, test, type Page } from '@playwright/test';
import argon2 from 'argon2';
import { createPrisma } from '../apps/server/src/db.js';
import { DEMO_ORG_ID } from '../apps/server/src/seed.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';
import { loginGate } from './support/login-gate.js';

const cabinetUrl = () => process.env.E2E_CABINET_URL!;
const playerUrl = () => process.env.E2E_PLAYER_URL!;
const PASSWORD = 'e2e-Role-Password-12345';

/** Waits for the first tab of the role (a specific heading: the login page has an h1 too). */
async function login(page: Page, loginName: string, password: string, firstTab = 'Розклад') {
  await page.goto(cabinetUrl());
  await page.getByLabel('Логін').fill(loginName);
  await page.getByLabel('Пароль').fill(password);
  await loginGate();
  await page.getByRole('button', { name: 'Увійти' }).click();
  await expect(page.getByRole('heading', { level: 1, name: firstTab })).toBeVisible();
}

// The stack is shared by all specs: restore the name that the others (and the seed) expect.
test.afterAll(async () => {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    await db.user.deleteMany({ where: { login: { in: ['e2e-editor', 'e2e-viewer'] } } });
    await db.organization.update({
      where: { id: DEMO_ORG_ID },
      data: { name: 'Дитяча поліклініка', subtitle: 'Розклад прийому лікарів' },
    });
  } finally {
    await db.$disconnect();
  }
});

test('task 3.6: admin renames the organization, a paired board shows it; editor and viewer cannot', async ({
  page: admin,
  browser,
}) => {
  await login(admin, ADMIN_LOGIN, ADMIN_PASSWORD);

  // Pair a player to floor 1.
  const ctx = await browser.newContext({ locale: 'uk-UA' });
  const player = await ctx.newPage();
  try {
    await player.goto(playerUrl());
    const label = await player.locator('.pair-code').getAttribute('aria-label');
    const code = (label ?? '').replace(/\s/g, '');
    expect(code).toMatch(/^\d{6}$/);
    await admin.getByRole('link', { name: 'Екрани' }).click();
    await admin.getByRole('button', { name: 'Підключити екран' }).click();
    const dialog = admin.getByRole('dialog', { name: 'Підключення екрана' });
    await dialog.getByLabel('Код з екрана').fill(code);
    await dialog.getByRole('button', { name: 'Далі' }).click();
    await dialog.getByLabel('Назва екрана').fill('Org test');
    const select = dialog.getByLabel('Поверх');
    const value = await select.locator('option', { hasText: /^Поверх 1\b/ }).getAttribute('value');
    await select.selectOption(value!);
    await dialog.getByRole('button', { name: 'Підключити', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(player.getByRole('heading', { level: 1 })).toBeVisible();

    // Rename through the real admin UI.
    await admin.getByRole('link', { name: 'Вигляд' }).click();
    await admin.getByLabel('Назва закладу').fill('Лікарня Нова e2e');
    await admin.getByLabel('Підзаголовок (необов’язково)').fill('Підзаголовок e2e');
    await admin.getByRole('button', { name: 'Зберегти назву' }).click();
    await expect(admin.getByText('Назву збережено', { exact: false }).first()).toBeVisible();

    // The board picks the change up (WebSocket or the 30 s poll).
    await expect(player.getByRole('heading', { level: 1 })).toHaveText('Лікарня Нова e2e', {
      timeout: 45_000,
    });
    await expect(player.locator('.sub')).toContainText('Підзаголовок e2e');
  } finally {
    await ctx.close();
  }

  // Editor and viewer: UI is read-only and the API refuses.
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    const passwordHash = await argon2.hash(PASSWORD);
    await db.user.deleteMany({ where: { login: { in: ['e2e-editor', 'e2e-viewer'] } } });
    for (const role of ['editor', 'viewer'] as const) {
      await db.user.create({
        data: {
          organizationId: DEMO_ORG_ID,
          login: `e2e-${role}`,
          name: role,
          role,
          passwordHash,
        },
      });
    }
  } finally {
    await db.$disconnect();
  }
  test
    .info()
    .annotations.push({ type: 'cleanup', description: 'organization restored in afterAll' });
  for (const role of ['editor', 'viewer']) {
    const c = await browser.newContext({ locale: 'uk-UA' });
    const page = await c.newPage();
    try {
      await login(page, `e2e-${role}`, PASSWORD, role === 'viewer' ? 'Екрани' : 'Розклад');
      await page.getByRole('link', { name: 'Вигляд' }).click();
      await expect(
        page.getByText('Змінювати назву закладу може лише адміністратор.'),
      ).toBeVisible();
      await expect(page.getByLabel('Назва закладу')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Зберегти назву' })).toHaveCount(0);
      const res = await page.evaluate(async () => {
        const r = await fetch('/api/organization', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: 'Хак', subtitle: '' }),
        });
        return r.status;
      });
      expect(res).toBe(403);
    } finally {
      await c.close();
    }
  }
});

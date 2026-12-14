import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';
import { buildScheduleXlsx, FIXTURE_DOCTORS } from './support/schedule-xlsx.js';
import { loginGate } from './support/login-gate.js';

const cabinetUrl = () => process.env.E2E_CABINET_URL!;
const playerUrl = () => process.env.E2E_PLAYER_URL!;

async function expectNoAxeViolations(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(
    violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
  ).toEqual([]);
}

/** Opens the player in its own browser context (own localStorage) and returns the pairing code. */
async function openUnpairedPlayer(browser: Browser) {
  const context = await browser.newContext({ locale: 'uk-UA' });
  const page = await context.newPage();
  await page.goto(playerUrl());
  const label = await page.locator('.pair-code').getAttribute('aria-label');
  const code = (label ?? '').replace(/\s/g, '');
  expect(code).toMatch(/^\d{6}$/);
  // The pairing screen is read from a distance and by assistive tech: the code needs a name.
  await expectNoAxeViolations(page);
  return { context, page, code };
}

async function pairScreen(admin: Page, code: string, name: string, floor: number) {
  await admin.getByRole('button', { name: 'Підключити екран' }).click();
  const dialog = admin.getByRole('dialog', { name: 'Підключення екрана' });
  await dialog.getByLabel('Код з екрана').fill(code);
  await dialog.getByRole('button', { name: 'Далі' }).click();
  await dialog.getByLabel('Назва екрана').fill(name);
  const select = dialog.getByLabel('Поверх');
  const value = await select
    .locator('option', { hasText: new RegExp(`^Поверх ${floor}\\b`) })
    .getAttribute('value');
  expect(value).not.toBeNull();
  await select.selectOption(value!);
  await dialog.getByRole('button', { name: 'Підключити', exact: true }).click();
  await expect(admin.getByText(`Екран «${name}» підключено`).first()).toBeVisible();
  await expect(dialog).toBeHidden();
}

test('MVP: login, Excel import, two screens each show only their floor', async ({
  page: admin,
  browser,
}) => {
  // 1. Login
  await admin.goto(cabinetUrl());
  await admin.getByLabel('Логін').fill(ADMIN_LOGIN);
  await admin.getByLabel('Пароль').fill(ADMIN_PASSWORD);
  await loginGate();
  await admin.getByRole('button', { name: 'Увійти' }).click();
  await expect(admin.getByRole('heading', { level: 1, name: 'Розклад' })).toBeVisible();

  // 2. Import the generated .xlsx
  await admin.locator('input[type="file"]').setInputFiles({
    name: 'schedule.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: await buildScheduleXlsx(),
  });
  const importDialog = admin.getByRole('dialog');
  await importDialog.getByRole('button', { name: 'Імпортувати' }).click();
  await expect(importDialog).toBeHidden();
  for (const d of FIXTURE_DOCTORS) {
    await expect(admin.getByText(d.name, { exact: true }).first()).toBeVisible();
  }
  await expectNoAxeViolations(admin);

  // 3. Two unpaired players show a code; the admin enters each code and picks a floor
  const p1 = await openUnpairedPlayer(browser);
  const p2 = await openUnpairedPlayer(browser);
  expect(p1.code).not.toBe(p2.code);
  try {
    await admin.getByRole('link', { name: 'Екрани' }).click();
    await expect(admin.getByRole('heading', { level: 1, name: 'Екрани' })).toBeVisible();
    await pairScreen(admin, p1.code, 'Табло 1 поверх', 1);
    await pairScreen(admin, p2.code, 'Табло 2 поверх', 2);

    // 4. Each player switches to the board with its own floor only
    for (const [p, floor] of [
      [p1, 1],
      [p2, 2],
    ] as const) {
      const own = FIXTURE_DOCTORS.filter((d) => d.floor === floor);
      const others = FIXTURE_DOCTORS.filter((d) => d.floor !== floor);
      const cabinets = p.page.locator('tbody td.c-cab');
      await expect(p.page.getByRole('heading', { level: 1 })).toHaveText('Дитяча поліклініка');
      // Cabinets do not depend on the board language; names are kept as a second signal.
      // Positive checks come first, so the absence checks below cannot pass on an empty board.
      await expect(p.page.locator('table.sched:not(.measure) tbody tr')).toHaveCount(own.length);
      for (const d of own) {
        await expect(cabinets.filter({ hasText: new RegExp(`^${d.cabinet}$`) })).toHaveCount(1);
        await expect(p.page.getByText(d.name, { exact: true })).toBeVisible();
      }
      for (const d of others) {
        await expect(cabinets.filter({ hasText: new RegExp(`^${d.cabinet}$`) })).toHaveCount(0);
        await expect(p.page.getByText(d.name, { exact: true })).toHaveCount(0);
      }
      await expect(p.page.locator('.sub')).toContainText(`${floor} поверх`);
    }
    await expectNoAxeViolations(p1.page);
  } finally {
    await p1.context.close();
    await p2.context.close();
  }
});

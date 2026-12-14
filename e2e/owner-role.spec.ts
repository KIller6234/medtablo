// The clinic owner (ADR 0018) in the users tab: an administrator sees the owner row labelled
// «Власник» with nothing to change; the owner hands the clinic over with the keyboard only; a long
// login still fits a narrow phone. Runs inside a SECOND organization.
//
// Run: LD_LIBRARY_PATH=/home/yusig/pwlibs/root/usr/lib/x86_64-linux-gnu npx playwright test --project=chromium e2e/owner-role.spec.ts
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { loginGate } from './support/login-gate.js';
import {
  createSecondOrg,
  ORG2_LOGIN,
  ORG2_PASSWORD,
  type SecondOrg,
} from './support/second-org.js';

const root = path.resolve(import.meta.dirname, '..');
const DEPUTY = 'e2e-deputy-with-a-very-long-login-name';
const EDITOR = 'e2e-owner-editor';

let org: SecondOrg;
const contexts: BrowserContext[] = [];

test.beforeAll(async () => {
  org = await createSecondOrg(5);
  // No API appoints the first owner yet, so the rows are written straight into the database.
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    const first = await db.user.update({
      where: { login: ORG2_LOGIN },
      data: { role: 'owner' },
    });
    for (const [login, role] of [
      [DEPUTY, 'admin'],
      [EDITOR, 'editor'],
    ] as const) {
      await db.user.create({
        data: { organizationId: org.id, login, role, passwordHash: first.passwordHash },
      });
    }
  } finally {
    await db.$disconnect();
  }
});
test.afterAll(async () => {
  for (const c of contexts.splice(0)) await c.close().catch(() => {});
  await org?.remove().catch(() => {});
});

async function openUsers(browser: Browser, login: string): Promise<Page> {
  const context = await browser.newContext({
    locale: 'uk-UA',
    viewport: { width: 1280, height: 720 },
  });
  contexts.push(context);
  const page = await context.newPage();
  await page.goto(process.env.E2E_CABINET_URL!);
  await page.getByLabel('Логін').fill(login);
  await page.getByLabel('Пароль', { exact: true }).fill(ORG2_PASSWORD);
  await loginGate();
  await page.getByRole('button', { name: 'Увійти' }).click();
  await page.getByRole('link', { name: 'Користувачі' }).click();
  await expect(page.getByRole('rowheader', { name: EDITOR })).toBeVisible();
  return page;
}

const row = (page: Page, login: string) =>
  page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: login }) });

async function expectAccessible(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(
    violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id),
  ).toEqual([]);
}

test('the owner row is protected and ownership moves with the keyboard only', async ({
  browser,
}) => {
  test.setTimeout(180_000);

  // An administrator sees the owner but cannot touch the account.
  const deputy = await openUsers(browser, DEPUTY);
  const ownerRow = row(deputy, ORG2_LOGIN);
  await expect(ownerRow.getByRole('cell', { name: 'Власник', exact: true })).toBeVisible();
  await expect(ownerRow).toContainText('Власника не можна змінити чи видалити.');
  await expect(ownerRow.getByRole('combobox')).toHaveCount(0);
  await expect(ownerRow.getByRole('button')).toHaveCount(0);
  await expect(deputy.getByRole('button', { name: /Передати власність/ })).toHaveCount(0);
  await expect(row(deputy, EDITOR).getByRole('combobox').locator('option')).toHaveCount(3);
  await expectAccessible(deputy);
  await deputy.screenshot({ path: path.join(root, 'docs/screenshots/admin-owner.png') });

  // The owner: the offer exists for administrators only.
  const owner = await openUsers(browser, ORG2_LOGIN);
  await expect(
    row(owner, ORG2_LOGIN).getByRole('cell', { name: 'Власник', exact: true }),
  ).toBeVisible();
  await expect(row(owner, EDITOR).getByRole('button', { name: /Передати власність/ })).toHaveCount(
    0,
  );
  const transfer = owner.getByRole('button', { name: `Передати власність: ${DEPUTY}` });
  await expectAccessible(owner);
  await owner.setViewportSize({ width: 320, height: 800 });
  const wide = await owner.evaluate(() =>
    [...document.querySelectorAll('main *:not(.sr-only):not(thead):not(thead *)')]
      .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1)
      .map((el) => el.tagName),
  );
  expect(wide).toEqual([]);
  await owner.setViewportSize({ width: 1280, height: 720 });

  // Escape cancels and the focus returns to the button.
  await transfer.focus();
  await owner.keyboard.press('Enter');
  const dialog = owner.getByRole('alertdialog');
  await expect(dialog.getByRole('button', { name: 'Скасувати' })).toBeFocused();
  await expectAccessible(owner);
  await owner.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(transfer).toBeFocused();

  // Confirm with Tab + Enter.
  await owner.keyboard.press('Enter');
  await owner.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Передати власність' })).toBeFocused();
  await owner.keyboard.press('Enter');
  await expect(
    row(owner, DEPUTY).getByRole('cell', { name: 'Власник', exact: true }),
  ).toBeVisible();
  await expect(owner.getByRole('button', { name: /Передати власність/ })).toHaveCount(0);
  // Still signed in, now an ordinary administrator.
  await expect(owner.getByRole('rowheader', { name: EDITOR })).toBeVisible();

  // The new owner has to sign in again; the journal names the action.
  await deputy.reload();
  await expect(deputy.getByRole('button', { name: 'Увійти' })).toBeVisible();
  await owner.getByRole('link', { name: 'Журнал' }).click();
  await expect(owner.getByRole('table', { name: 'Журнал дій' })).toContainText(
    'Передано власність',
  );
});

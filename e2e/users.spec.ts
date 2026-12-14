// SPEC 6.6.3 and 6.6.4 through the admin UI: the admin adds an editor; the editor signs in, runs a
// test alert and «Відбій» but cannot change the alert settings or open the admin tabs; the editor
// changes the own password; the server owner's CLI sets one again; the journal shows it all.
// Runs inside a SECOND organization, so its test alert never reaches the boards of other specs.
//
// Run: LD_LIBRARY_PATH=/home/yusig/pwlibs/root/usr/lib/x86_64-linux-gnu npx playwright test --project=chromium e2e/users.spec.ts
import { execFileSync } from 'node:child_process';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { loginGate } from './support/login-gate.js';
import {
  createSecondOrg,
  ORG2_LOGIN,
  ORG2_PASSWORD,
  type SecondOrg,
} from './support/second-org.js';

const EDITOR = 'e2e-editor';
const FIRST = 'Editor-First-Pass-1';
const OWN = 'Editor-Chose-Own-Pass-2';
const BY_OWNER = 'Owner-Set-This-Pass-3';

let org: SecondOrg;
const contexts: BrowserContext[] = [];

test.beforeAll(async () => {
  org = await createSecondOrg(5);
});
test.afterAll(async () => {
  for (const c of contexts.splice(0)) await c.close().catch(() => {});
  await org?.remove().catch(() => {});
});

async function signIn(browser: Browser, login: string, password: string): Promise<Page> {
  const context = await browser.newContext({ locale: 'uk-UA' });
  contexts.push(context);
  const page = await context.newPage();
  await page.goto(process.env.E2E_CABINET_URL!);
  await page.getByLabel('Логін').fill(login);
  await page.getByLabel('Пароль', { exact: true }).fill(password);
  await loginGate();
  await page.getByRole('button', { name: 'Увійти' }).click();
  return page;
}

const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });

async function expectAccessible(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(
    violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id),
  ).toEqual([]);
}

/** WCAG 1.4.10: nothing scrolls sideways on a narrow phone. */
async function expectNoSideScroll(page: Page) {
  for (const width of [320, 375]) {
    await page.setViewportSize({ width, height: 800 });
    const over = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(over, `${page.url()} at ${width}px`).toBeLessThanOrEqual(0);
    // `body` clips horizontal overflow, so also look for anything that sticks out.
    const wide = await page.evaluate(() =>
      [...document.querySelectorAll('main *:not(.sr-only):not(thead):not(thead *)')]
        .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1)
        .map((el) => el.tagName),
    );
    expect(wide, `${page.url()} at ${width}px`).toEqual([]);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

test('admin adds an editor; the editor tests alerts and changes the password; journal', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const admin = await signIn(browser, ORG2_LOGIN, ORG2_PASSWORD);
  await admin.getByRole('link', { name: 'Користувачі' }).click();
  await admin.getByRole('button', { name: 'Додати користувача' }).click();
  const dialog = admin.getByRole('dialog', { name: 'Новий користувач' });
  await dialog.getByLabel('Логін', { exact: true }).fill(EDITOR);
  await dialog.getByLabel('Роль', { exact: true }).selectOption('editor');
  await dialog.getByLabel('Пароль', { exact: true }).fill(FIRST);
  await dialog.getByLabel('Пароль ще раз').fill(FIRST);
  await expectAccessible(admin);
  await dialog.getByRole('button', { name: 'Додати' }).click();
  await expect(admin.getByRole('rowheader', { name: EDITOR })).toBeVisible();
  await expectAccessible(admin);
  await expectNoSideScroll(admin);

  const editor = await signIn(browser, EDITOR, FIRST);
  await expect(heading(editor, 'Розклад')).toBeVisible();
  await expect(editor.getByRole('link', { name: 'Користувачі' })).toHaveCount(0);
  await expect(editor.getByRole('link', { name: 'Журнал' })).toHaveCount(0);
  await editor.getByRole('link', { name: 'Тривоги' }).click();
  await expect(
    editor.getByText('Змінювати налаштування тривог може лише адміністратор.'),
  ).toBeVisible();
  await editor.getByRole('button', { name: 'Тест червоний' }).click();
  await editor.getByRole('alertdialog').getByRole('button', { name: 'Запустити тест' }).click();
  await expect(editor.locator('[data-test-state="red"]')).toBeVisible();
  const off = editor.getByRole('button', { name: 'Відбій' });
  await off.click();
  await expect(editor.locator('[data-test-state="off"]')).toBeVisible();
  await expect(off).toBeFocused();
  await expectNoSideScroll(editor); // the alert status list

  await editor.getByRole('button', { name: 'Змінити пароль' }).click();
  const own = editor.getByRole('dialog', { name: 'Зміна пароля' });
  await own.getByLabel('Поточний пароль').fill(FIRST);
  await own.getByLabel('Новий пароль', { exact: true }).fill(OWN);
  await own.getByLabel('Новий пароль ще раз').fill(OWN);
  await own.getByRole('button', { name: 'Зберегти пароль' }).click();
  await expect(editor.getByText('Пароль змінено.', { exact: false })).toBeVisible();
  await editor.reload();
  await expect(heading(editor, 'Тривоги')).toBeVisible(); // this session stays
  await editor.getByRole('button', { name: 'Вийти' }).click();
  const again = await signIn(browser, EDITOR, OWN);
  await expect(heading(again, 'Розклад')).toBeVisible();

  // The server owner's tool: password on stdin, the user is signed out everywhere.
  const out = execFileSync(
    process.execPath,
    ['--import', 'tsx', 'apps/server/src/reset-password-cli.ts', EDITOR],
    {
      env: { PATH: process.env.PATH, DATABASE_URL: process.env.E2E_DATABASE_URL },
      input: `${BY_OWNER}\n`,
      encoding: 'utf8',
    },
  );
  expect(out).toContain('Password changed');
  expect(out).not.toContain(BY_OWNER);
  await again.reload();
  await expect(again.getByRole('button', { name: 'Увійти' })).toBeVisible();

  await admin.getByRole('link', { name: 'Журнал' }).click();
  const journal = admin.getByRole('table', { name: 'Журнал дій' });
  for (const text of [
    'Задано новий пароль користувачу',
    'Власник сервера',
    'Змінено власний пароль',
    'Почалась тривога',
    'Відбій тривоги',
    'Додано користувача',
  ]) {
    await expect(journal).toContainText(text);
  }
  await expectAccessible(admin);
  await expectNoSideScroll(admin);

  // Delete: the account is gone from the list and the focus stays on the page.
  await admin.getByRole('link', { name: 'Користувачі' }).click();
  await admin.getByRole('button', { name: `Видалити: ${EDITOR}` }).click();
  await admin.getByRole('alertdialog').getByRole('button', { name: 'Видалити' }).click();
  await expect(admin.getByRole('rowheader', { name: EDITOR })).toHaveCount(0);
  await expect(admin.getByRole('button', { name: 'Додати користувача' })).toBeFocused();
});

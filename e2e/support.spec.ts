// КК-7 + СА-8 (ADR 0047): the cabinet writes to support with a file, the superadmin answers, the
// cabinet reads the answer; an article of the knowledge base written in the superadmin is found in the
// cabinet's help. Hostile files are refused by their bytes, not by their name.
//
// Run: LD_LIBRARY_PATH=$HOME/pwlibs/root/usr/lib/x86_64-linux-gnu npx playwright test --project=chromium e2e/support.spec.ts
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { loginGate } from './support/login-gate.js';
import { createStaff, signInToClients } from './support/platform-session.js';
import {
  createSecondOrg,
  ORG2_LOGIN,
  ORG2_PASSWORD,
  type SecondOrg,
} from './support/second-org.js';

const shots = path.resolve(import.meta.dirname, '..', 'docs', 'screenshots');
const SUFFIX = '_support';
const RUN = Date.now().toString(36);
const OWNER = `support-owner-${RUN}@platform.example`;
const SLUG = `e2e-support-${RUN}`;
const SUBJECT = `Екран у холі не показує розклад ${RUN}`;
let org: SecondOrg;

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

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

test.beforeAll(async () => {
  org = await createSecondOrg(5, SUFFIX);
});
test.afterAll(async () => {
  // The answers of the team leave rows in the immutable platform journal, so the clinic itself stays.
  await withDb(async (db) => {
    await db.supportNote.deleteMany({ where: { organizationId: org.id } });
    await db.supportTicket.deleteMany({ where: { organizationId: org.id } });
    await db.kbArticle.deleteMany({ where: { slug: SLUG } });
  });
});

test('cabinet writes with a file, superadmin answers, cabinet reads; the help finds a new article', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await loginGate();
  await page.goto(process.env.E2E_CABINET_URL!);
  await page.getByLabel('Логін').fill(`${ORG2_LOGIN}${SUFFIX}`);
  await page.getByLabel('Пароль').fill(ORG2_PASSWORD);
  await page.getByRole('button', { name: 'Увійти' }).click();

  // The cabinet: a new request with a file.
  await page.getByRole('link', { name: 'Підтримка' }).click();
  await expect(page.getByText(/Звернень ще немає/)).toBeVisible();
  await page.getByRole('button', { name: 'Нове звернення' }).click();
  await page.getByLabel('Тема').fill(SUBJECT);
  await page.getByLabel('Категорія').selectOption('screens');
  await page
    .getByLabel('Опишіть питання')
    .fill('Чорний екран.\nПісля вимкнення світла не підключається.');

  // A file whose bytes are SVG is refused whatever its name says.
  await page.getByLabel('Файли').setInputFiles({
    name: 'evil.png',
    mimeType: 'image/png',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'),
  });
  await page.getByRole('button', { name: 'Надіслати' }).click();
  await expect(page.getByRole('alert')).toContainText('Дозволені лише файли PNG');
  await page.getByRole('button', { name: 'Прибрати файл «evil.png»' }).click();

  await page
    .getByLabel('Файли')
    .setInputFiles({ name: 'знімок.png', mimeType: 'image/png', buffer: PNG });
  await page.screenshot({ path: path.join(shots, 'support-cabinet-new.png'), fullPage: true });
  expect(await serious(page)).toEqual([]);
  await page.getByRole('button', { name: 'Надіслати' }).click();
  await expect(page.getByRole('heading', { level: 2, name: SUBJECT })).toBeFocused();
  await expect(page.getByText('Нове', { exact: true })).toBeVisible();
  const download = page.getByRole('link', { name: /знімок\.png/ });
  await expect(download).toBeVisible();
  // A download, never a page: attachment + nosniff + a locked CSP.
  const file = await page.request.get(
    new URL((await download.getAttribute('href'))!, page.url()).href,
  );
  expect(file.status()).toBe(200);
  expect(file.headers()['content-disposition']).toMatch(/^attachment;/);
  expect(file.headers()['x-content-type-options']).toBe('nosniff');
  expect(file.headers()['content-security-policy']).toBe("default-src 'none'; sandbox");
  expect(Buffer.from(await file.body()).equals(PNG)).toBe(true);
  await page.screenshot({ path: path.join(shots, 'support-cabinet-thread.png'), fullPage: true });

  // The superadmin: the queue, the request, the answer, a note.
  const secret = createStaff(OWNER, 'owner');
  const staffContext = await browser.newContext({ locale: 'uk-UA' });
  const staff = await staffContext.newPage();
  await staff.setViewportSize({ width: 1440, height: 900 });
  await signInToClients(staff, OWNER, secret);
  await staff.getByRole('navigation').getByRole('link', { name: 'Підтримка' }).click();
  await expect(staff.getByRole('heading', { level: 1, name: 'Підтримка' })).toBeFocused();
  await staff.getByLabel(/Пошук/).fill(RUN);
  await staff.keyboard.press('Enter');
  const row = staff.getByRole('row').filter({ hasText: SUBJECT });
  await expect(row).toContainText('Другий заклад (e2e)_support');
  await expect(row).toContainText('Нове');
  await staff.screenshot({
    path: path.join(shots, 'support-superadmin-queue.png'),
    fullPage: true,
  });
  expect(await serious(staff)).toEqual([]);
  await row.getByRole('link', { name: new RegExp(SUBJECT) }).click();
  await expect(staff.getByRole('heading', { level: 2, name: SUBJECT })).toBeFocused();
  await expect(staff.getByText('Чорний екран.')).toBeVisible();

  await staff.getByLabel('Нова нотатка').fill('Внутрішня: перевірити мережу клієнта');
  await staff.getByRole('button', { name: 'Додати нотатку' }).click();
  await expect(staff.getByText('Нотатку додано.')).toBeVisible();

  await staff.getByLabel('Текст відповіді').fill('Перезапустіть застосунок і введіть новий код.');
  await staff.getByRole('button', { name: 'Надіслати відповідь' }).click();
  await expect(staff.getByText(/Відповідь надіслано/)).toBeVisible();
  await staff.screenshot({
    path: path.join(shots, 'support-superadmin-thread.png'),
    fullPage: true,
  });
  expect(await serious(staff)).toEqual([]);

  // The cabinet reads the answer, and the internal note is nowhere in the page.
  await page.reload();
  await page.getByRole('link', { name: 'Підтримка' }).click();
  await expect(page.getByText('Чекає вашої відповіді')).toBeVisible();
  await page.getByRole('button', { name: new RegExp(SUBJECT) }).click();
  await expect(page.getByText('Перезапустіть застосунок і введіть новий код.')).toBeVisible();
  await expect(page.getByText('Підтримка МедТабло')).toBeVisible();
  await expect(page.getByText('Внутрішня')).toHaveCount(0);
  await page.getByLabel('Ваша відповідь').fill('Допомогло, дякуємо.');
  await page.getByRole('button', { name: 'Надіслати відповідь' }).click();
  await expect(page.getByText('Відповідь надіслано.')).toBeVisible();
  await expect(page.getByText('В роботі', { exact: true })).toBeVisible();

  // The knowledge base: written in the superadmin, found in the cabinet.
  await staff.getByRole('navigation').getByRole('link', { name: 'База знань' }).click();
  await expect(staff.getByRole('heading', { level: 1, name: 'База знань' })).toBeFocused();
  await expect(
    staff.getByRole('row').filter({ hasText: 'Як підключити екран кодом' }),
  ).toContainText('Опубліковано');
  await staff.getByRole('button', { name: 'Нова стаття' }).click();
  await staff.getByLabel(/Адреса/).fill(SLUG);
  await staff.getByLabel('Заголовок', { exact: true }).fill(`Резервне живлення ${RUN}`);
  await staff
    .getByLabel('Текст', { exact: true })
    .fill(
      '## Живлення\n\nПідключіть **блок безперебійного живлення**:\n\n- вимкніть екран\n- вставте шнур\n\n<script>alert(1)</script>',
    );
  await staff.getByLabel(/Опубліковано/).check();
  await staff.screenshot({ path: path.join(shots, 'kb-superadmin-edit.png'), fullPage: true });
  expect(await serious(staff)).toEqual([]);
  await staff.getByRole('button', { name: 'Зберегти' }).click();
  await expect(staff.getByText('Статтю збережено.')).toBeVisible();

  await page.getByRole('link', { name: 'Допомога' }).click();
  await expect(page.getByRole('button', { name: 'Як підключити екран кодом' })).toBeVisible();
  await page.getByLabel('Пошук за словами').fill(`безперебійного ${RUN}`);
  await page.getByRole('button', { name: 'Шукати' }).click();
  await page.getByRole('button', { name: `Резервне живлення ${RUN}` }).click();
  await expect(
    page.getByRole('heading', { level: 2, name: `Резервне живлення ${RUN}` }),
  ).toBeFocused();
  await expect(page.getByRole('listitem').filter({ hasText: 'вимкніть екран' })).toBeVisible();
  // A tag in the text is text on the page, and nothing ran.
  await expect(page.getByText('<script>alert(1)</script>')).toBeVisible();
  await page.screenshot({ path: path.join(shots, 'help-cabinet-article.png'), fullPage: true });
  expect(await serious(page)).toEqual([]);

  // A draft is not shown to the clinic.
  await staff
    .getByRole('button', { name: new RegExp(`Змінити статтю «Резервне живлення ${RUN}»`) })
    .click();
  await staff.getByLabel(/Опубліковано/).uncheck();
  await staff.getByRole('button', { name: 'Зберегти' }).click();
  await expect(staff.getByText('Статтю збережено.')).toBeVisible();
  await page.getByRole('button', { name: 'До списку статей' }).click();
  await page.getByLabel('Пошук за словами').fill(`безперебійного ${RUN}`);
  await page.getByRole('button', { name: 'Шукати' }).click();
  await expect(page.getByText(/Нічого не знайдено/)).toBeVisible();

  await staffContext.close();
});

test('the forms work from the keyboard alone, and the tabs fit a 360 px screen', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await loginGate();
  await page.goto(process.env.E2E_CABINET_URL!);
  await page.getByLabel('Логін').fill(`${ORG2_LOGIN}${SUFFIX}`);
  await page.getByLabel('Пароль').fill(ORG2_PASSWORD);
  await page.getByRole('button', { name: 'Увійти' }).click();
  await page.getByRole('link', { name: 'Підтримка' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Ваші звернення' })).toBeVisible();

  // Open the form with Enter, send it empty with Enter: the first wrong field takes the focus.
  const newButton = page.getByRole('button', { name: 'Нове звернення' });
  await newButton.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 2, name: 'Нове звернення' })).toBeFocused();
  await page.getByRole('button', { name: 'Надіслати' }).focus();
  await page.keyboard.press('Enter');
  const subject = page.getByLabel('Тема');
  await expect(subject).toBeFocused();
  await expect(subject).toHaveAttribute('aria-invalid', 'true');
  await expect(subject).toHaveAccessibleDescription(/від 3 до 150/);

  // Fill the fields with Tab order: subject, category, text, files, send, cancel.
  await page.keyboard.type(`Клавіатура ${RUN}`);
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Категорія')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Опишіть питання')).toBeFocused();
  await page.keyboard.type('Заповнено без миші.');
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Файли')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Надіслати' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Скасувати' })).toBeFocused();
  // Cancel brings the focus back to the button that opened the form.
  await page.keyboard.press('Enter');
  await expect(newButton).toBeFocused();

  // A 360 px screen: the list, the form and the thread have no serious violations and no sideways scroll.
  await page.setViewportSize({ width: 360, height: 740 });
  expect(await serious(page)).toEqual([]);
  await newButton.click();
  await page.getByLabel('Тема').fill(`Вузький екран ${RUN}`);
  await page.getByLabel('Опишіть питання').fill('Перевірка 360 px.');
  await page
    .getByLabel('Файли')
    .setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByRole('heading', { level: 3, name: 'Обрані файли (1)' })).toBeVisible();
  await page.screenshot({ path: path.join(shots, 'support-cabinet-360.png'), fullPage: true });
  expect(await serious(page)).toEqual([]);
  await page.getByRole('button', { name: 'Надіслати' }).click();
  await expect(page.getByRole('heading', { level: 2, name: `Вузький екран ${RUN}` })).toBeFocused();
  expect(await serious(page)).toEqual([]);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  await page.getByRole('button', { name: 'До списку звернень' }).click();
  await expect(
    page.getByRole('button', { name: new RegExp(`Вузький екран ${RUN}`) }),
  ).toBeFocused();

  // The help: search with the keyboard, open an article with Enter, come back to the same link.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole('link', { name: 'Допомога' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Статті' })).toBeVisible();
  await page.getByLabel('Пошук за словами').focus();
  await page.keyboard.type('екран');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'Знайдено статей' })).toBeVisible();
  const first = page.getByRole('button', { name: 'Як підключити екран кодом' });
  await first.focus();
  await page.keyboard.press('Enter');
  await expect(
    page.getByRole('heading', { level: 2, name: 'Як підключити екран кодом' }),
  ).toBeFocused();
  await expect(page).toHaveTitle(/Як підключити екран кодом — Допомога/);
  await page.getByRole('button', { name: 'До списку статей' }).focus();
  await page.keyboard.press('Enter');
  await expect(first).toBeFocused();

  await page.setViewportSize({ width: 360, height: 740 });
  await page.screenshot({ path: path.join(shots, 'help-cabinet-360.png'), fullPage: true });
  expect(await serious(page)).toEqual([]);
});

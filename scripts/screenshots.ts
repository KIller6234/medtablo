// Screenshots for docs/USER_GUIDE.md. Also a literal walkthrough of the guide: every button is found
// by the exact name the guide prints, so a renamed button makes this script fail.
//
// Runs a temporary, isolated stack (embedded Postgres, free ports, demo data, test password; no .env,
// no network) and writes docs/screenshots/guide/*.png. About 4 minutes (the offline badge needs 2).
//
// Run: LD_LIBRARY_PATH=$HOME/pwlibs/root/usr/lib/x86_64-linux-gnu npx tsx scripts/screenshots.ts
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  chromium,
  expect,
  type Browser,
  type Locator,
  type Page,
  type WebSocketRoute,
} from '@playwright/test';
import { ADMIN_LOGIN, ADMIN_PASSWORD, startStack } from '../e2e/support/stack.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'docs/screenshots/guide');
const NEW_PASSWORD = 'guide-Password-67890';

async function shot(target: Page | Locator, name: string): Promise<void> {
  // Let transitions and web fonts settle.
  await new Promise((r) => setTimeout(r, 400));
  await target.screenshot({ path: path.join(out, `${name}.png`), animations: 'disabled' });
  console.log(`shot ${name}`);
}

const button = (scope: Page | Locator, name: string) =>
  scope.getByRole('button', { name, exact: true });

/** Opens a section of the admin by the name in the side menu. */
async function section(page: Page, name: string): Promise<void> {
  await page.getByRole('link', { name, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => window.scrollTo(0, 0));
}

async function login(page: Page, url: string, password: string): Promise<void> {
  await page.goto(url);
  await page.getByLabel('Логін').fill(ADMIN_LOGIN);
  await page.getByLabel('Пароль').fill(password);
  await button(page, 'Увійти').click();
}

async function openBoard(browser: Browser, url: string) {
  const context = await browser.newContext({
    locale: 'uk-UA',
    viewport: { width: 1280, height: 720 },
  });
  const link = { cut: false, sockets: [] as WebSocketRoute[] };
  await context.routeWebSocket(/\/ws\//, (ws) => {
    if (link.cut) return void ws.close();
    link.sockets.push(ws);
    ws.connectToServer();
  });
  const page = await context.newPage();
  await page.goto(url);
  const goOffline = async () => {
    link.cut = true;
    await context.route('**/api/**', (r) => r.abort());
    for (const ws of link.sockets) await ws.close().catch(() => {});
  };
  return { context, page, goOffline };
}

async function main(): Promise<void> {
  mkdirSync(out, { recursive: true });
  const stack = await startStack();
  const browser = await chromium.launch();
  try {
    // The e2e stack seeds an organization without doctors; seed again to add the 13 demo doctors.
    execFileSync(process.execPath, ['--import', 'tsx', 'apps/server/src/seed-cli.ts'], {
      cwd: root,
      stdio: 'inherit',
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        DATABASE_URL: stack.databaseUrl,
        SEED_ADMIN_PASSWORD: ADMIN_PASSWORD,
      },
    });

    const context = await browser.newContext({
      locale: 'uk-UA',
      viewport: { width: 1280, height: 800 },
      acceptDownloads: true,
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    const admin = await context.newPage();

    // 1. Login and password
    await admin.goto(stack.cabinetUrl);
    await expect(button(admin, 'Увійти')).toBeVisible();
    await shot(admin, '01-login');
    await login(admin, stack.cabinetUrl, ADMIN_PASSWORD);
    await expect(admin.getByRole('heading', { level: 1, name: 'Розклад' })).toBeVisible();
    await expect(admin.getByText('Уварова Оксана Олексіївна')).toBeVisible();

    await button(admin, 'Змінити пароль').click();
    const pw = admin.getByRole('dialog', { name: 'Зміна пароля' });
    await pw.getByLabel('Поточний пароль').fill(ADMIN_PASSWORD);
    await pw.getByLabel('Новий пароль', { exact: true }).fill(NEW_PASSWORD);
    await pw.getByLabel('Новий пароль ще раз').fill(NEW_PASSWORD);
    await shot(pw, '02-password');
    await button(pw, 'Зберегти пароль').click();
    await expect(
      admin.getByText('Пароль змінено. На інших пристроях потрібно увійти знову.'),
    ).toBeVisible();
    await button(admin, 'Вийти').click();
    await login(admin, stack.cabinetUrl, NEW_PASSWORD);
    await expect(admin.getByRole('heading', { level: 1, name: 'Розклад' })).toBeVisible();
    await expect(admin.getByText('Уварова Оксана Олексіївна')).toBeVisible();
    await shot(admin, '03-schedule');

    // 2. Schedule: add, edit, "no appointments", delete
    await button(admin, 'Додати лікаря').click();
    await admin.getByLabel(/^Поверх лікаря/).selectOption({ index: 1 });
    await admin.getByLabel(/^Спеціальність/).fill('Терапевт');
    await admin.getByLabel(/^ПІБ/).fill('Іваненко Олена Петрівна');
    await admin.getByLabel(/^Кабінет/).fill('15');
    for (const day of ['Пн', 'Вт', 'Ср', 'Чт', 'Пт'])
      await admin.getByLabel(new RegExp(`^${day}, години`)).fill('08:00–14:00');
    await admin.getByLabel(/^Примітка/).scrollIntoViewIfNeeded();
    await shot(admin, '04-doctor-form');
    await button(admin, 'Зберегти').click();
    await expect(admin.getByText('Лікаря додано: Іваненко Олена Петрівна').first()).toBeAttached();

    await button(admin, 'Редагувати: Іваненко Олена Петрівна').click();
    await admin.getByLabel('Прийому немає', { exact: true }).check();
    await admin.getByLabel(/^Примітка/).fill('Відпустка до 20.12');
    const save = button(admin, 'Зберегти');
    await save.scrollIntoViewIfNeeded();
    await shot(admin, '05-doctor-off');
    await save.click();
    await expect(admin.getByText('Збережено: Іваненко Олена Петрівна').first()).toBeAttached();

    await button(admin, 'Видалити: Іваненко Олена Петрівна').click();
    const del = admin.getByRole('alertdialog', { name: 'Видалити лікаря?' });
    await shot(del, '06-doctor-delete');
    await button(del, 'Видалити').click();
    await expect(
      admin.getByText('Лікаря видалено: Іваненко Олена Петрівна').first(),
    ).toBeAttached();

    // Order of rows: choose a floor, then the arrows work
    await admin.getByLabel('Поверх', { exact: true }).selectOption({ index: 1 });
    await expect(admin.getByRole('button', { name: /^Вниз: / }).first()).toBeVisible();
    await admin.getByLabel('Поверх', { exact: true }).selectOption({ index: 0 });

    // 3. Excel
    const download = admin.waitForEvent('download');
    await button(admin, 'Експорт в Excel').click();
    const tmp = mkdtempSync(path.join(tmpdir(), 'medtablo-guide-'));
    const file = path.join(tmp, 'rozklad.xlsx');
    await (await download).saveAs(file);
    await button(admin, 'Копіювати для Excel').click();
    await expect(admin.getByText(/Скопійовано рядків: \d+/).first()).toBeAttached();
    await admin.getByLabel('Файл розкладу .xlsx').setInputFiles(file);
    const imp = admin.getByRole('dialog', { name: 'Імпорт розкладу з Excel' });
    await expect(imp.getByText('Що буде зроблено')).toBeVisible();
    await expect(imp.getByLabel('Видалити лікарів, яких немає у файлі')).toBeVisible();
    await shot(imp, '07-import');
    await button(imp, 'Імпортувати').click();
    await expect(imp).toBeHidden();
    rmSync(tmp, { recursive: true, force: true });

    // 4. Floors and shelters
    await section(admin, 'Поверхи');
    await shot(admin, '08-floors');
    await button(admin, 'Редагувати: поверх 1').click();
    await admin
      .getByLabel(/^Адреса укриття/)
      .fill('Підвал головного корпусу, вхід з подвір’я, праворуч від реєстратури');
    await button(admin, 'Зберегти').scrollIntoViewIfNeeded();
    await shot(admin, '09-floor-edit');
    await button(admin, 'Зберегти').click();
    await expect(admin.getByText('Поверх 1 збережено').first()).toBeAttached();
    await expect(button(admin, 'Додати поверх')).toBeVisible();

    // 5. Screens: pair a board for floor 1 and one for all floors
    const board = await openBoard(browser, stack.playerUrl);
    await expect(board.page.locator('.pair-code')).toBeVisible();
    await shot(board.page, '10-board-code');
    const code = (
      (await board.page.locator('.pair-code').getAttribute('aria-label')) ?? ''
    ).replace(/\s/g, '');
    await section(admin, 'Екрани');
    await button(admin, 'Підключити екран').click();
    const pair = admin.getByRole('dialog', { name: 'Підключення екрана' });
    await pair.getByLabel('Код з екрана').fill(code);
    await shot(pair, '11-pair-code');
    await button(pair, 'Далі').click();
    await pair.getByLabel('Назва екрана').fill('1 поверх, реєстратура');
    const floorSelect = pair.getByLabel('Поверх');
    await floorSelect.selectOption({
      value: (await floorSelect
        .locator('option', { hasText: /^Поверх 1\b/ })
        .getAttribute('value'))!,
    });
    await shot(pair, '12-pair-floor');
    await button(pair, 'Підключити').click();
    await expect(
      admin.getByText('Екран «1 поверх, реєстратура» підключено').first(),
    ).toBeAttached();
    await expect(board.page.locator('table.sched:not(.measure)')).toBeVisible({ timeout: 20_000 });
    await expect(button(admin, 'Редагувати: 1 поверх, реєстратура')).toBeVisible();
    await expect(button(admin, 'Відключити: 1 поверх, реєстратура')).toBeVisible();
    await expect(admin.getByText('Онлайн', { exact: true }).first()).toBeVisible({
      timeout: 90_000,
    });
    await shot(admin, '13-screens');
    await shot(board.page, '14-board');

    // 6. Languages
    await section(admin, 'Мови');
    await expect(button(admin, 'Додати мову')).toBeVisible();
    await expect(admin.getByLabel('Змінювати мову кожні (секунд)')).toBeVisible();
    await admin.getByRole('checkbox', { name: /English/ }).check();
    await expect(button(admin, 'Зберегти мови')).toBeVisible();
    await shot(admin, '15-languages');
    await button(admin, 'Зберегти мови').click();
    await expect(admin.getByText('Є незбережені зміни')).toBeHidden();
    // Back to Ukrainian only, so the board screenshots below do not depend on the rotation moment.
    await admin.getByRole('checkbox', { name: /English/ }).uncheck();
    await button(admin, 'Зберегти мови').click();
    await expect(admin.getByText('Є незбережені зміни')).toBeHidden();
    await button(admin, 'Додати мову').click();
    const lang = admin.getByRole('dialog', { name: 'Нова мова' });
    await lang.getByLabel('Код мови').fill('pl');
    await lang.getByLabel('Назва мови').fill('Polski');
    await button(lang, 'Додати').click();
    await expect(lang).toBeHidden();
    await expect(admin.getByRole('button', { name: 'Імпорт з архіву' })).toBeVisible();
    await admin.getByRole('link', { name: 'Редагувати переклади: English' }).click();
    await admin.getByRole('tab', { name: 'Лікарі' }).click();
    await expect(button(admin, 'Транслітерувати всіх')).toBeVisible();
    await shot(admin, '16-translations');

    // 7. Appearance, name and logo
    await section(admin, 'Вигляд');
    await shot(admin, '17-appearance');
    await expect(button(admin, 'Зберегти назву')).toBeVisible();
    // A generated placeholder logo (blue square with a white cross).
    const dataUrl = await admin.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = c.height = 256;
      const g = c.getContext('2d')!;
      g.fillStyle = '#0b5cab';
      g.fillRect(0, 0, 256, 256);
      g.fillStyle = '#fff';
      g.fillRect(104, 48, 48, 160);
      g.fillRect(48, 104, 160, 48);
      return c.toDataURL('image/png');
    });
    await admin.getByLabel('Файл логотипа (PNG, JPEG або WebP)').setInputFiles({
      name: 'logo.png',
      mimeType: 'image/png',
      buffer: Buffer.from(dataUrl.split(',')[1]!, 'base64'),
    });
    const upload = button(admin, 'Завантажити логотип');
    await upload.scrollIntoViewIfNeeded();
    await shot(admin, '18-logo');
    await upload.click();
    await expect(button(admin, 'Видалити логотип')).toBeVisible();

    // 8. Alerts: settings, test yellow, test red, all clear
    await section(admin, 'Тривоги');
    await expect(admin.getByLabel('Область')).toBeVisible();
    await expect(admin.getByLabel('Тривалість сирени, секунд')).toBeVisible();
    await shot(admin, '19-alerts');
    const dialog = admin.getByRole('alertdialog', { name: 'Запустити тест тривоги?' });
    await button(admin, 'Тест жовтий').scrollIntoViewIfNeeded();
    await button(admin, 'Тест жовтий').click();
    await shot(dialog, '20-test-confirm');
    await button(dialog, 'Запустити тест').click();
    await expect(board.page.getByText('ЖОВТИЙ РІВЕНЬ НЕБЕЗПЕКИ').first()).toBeVisible();
    await shot(board.page, '21-board-yellow');
    await shot(admin, '22-test-running');
    // A test can be started at most once in 30 seconds.
    await admin.waitForTimeout(31_000);
    await button(admin, 'Тест червоний').click();
    await button(dialog, 'Запустити тест').click();
    await expect(board.page.getByText('ЧЕРВОНИЙ РІВЕНЬ НЕБЕЗПЕКИ').first()).toBeVisible();
    await shot(board.page, '23-board-red');
    await button(admin, 'Відбій').click();
    await expect(board.page.getByText('ВІДБІЙ ПОВІТРЯНОЇ ТРИВОГИ').first()).toBeVisible();
    await shot(board.page, '24-board-clear');

    // 9. Queue (dev mock of this isolated server; the customer's own system in real life)
    await section(admin, 'Черга');
    await admin.getByLabel('Показувати виклики з системи черги на табло').check();
    await admin.getByLabel('Адреса API черги').fill(`${stack.apiUrl}/api/dev/queue-mock?tick=1`);
    await admin.getByLabel('Інтервал опитування, секунд').fill('5');
    // The demo key of the built-in test queue (dev only); the mock returns a bare list.
    await admin.getByLabel('Ключ доступу (Bearer)').fill('dev-queue-key');
    await admin.getByLabel('Поле зі списком викликів').fill('');
    await button(admin, 'Зберегти').click();
    await expect(
      admin.getByText('Збережено. Табло оновиться протягом кількох секунд.').first(),
    ).toBeAttached();
    await button(admin, 'Перевірити зараз').click();
    await expect(admin.getByText('Відповідь отримано').first()).toBeVisible();
    await shot(admin, '25-queue');
    // The all clear stays 60 s, then the schedule returns.
    await expect(board.page.locator('table.sched:not(.measure)')).toBeVisible({ timeout: 90_000 });
    await expect(board.page.getByText('Запрошуємо').first()).toBeVisible({ timeout: 20_000 });
    await shot(board.page, '26-board-queue');

    // 10. Users and the audit log
    await section(admin, 'Користувачі');
    await button(admin, 'Додати користувача').click();
    const user = admin.getByRole('dialog', { name: 'Новий користувач' });
    await user.getByLabel('Логін').fill('registry');
    await user.getByLabel('Ім’я').fill('Реєстратура');
    await user.getByRole('combobox', { name: 'Роль' }).selectOption({ label: 'Адміністратор' });
    await user.getByLabel('Пароль', { exact: true }).fill(NEW_PASSWORD);
    await user.getByLabel('Пароль ще раз').fill(NEW_PASSWORD);
    await shot(user, '27-user-add');
    await button(user, 'Додати').click();
    await expect(admin.getByText('Користувача registry додано.').first()).toBeAttached();
    await expect(admin.getByRole('button', { name: /Задати пароль/ }).first()).toBeVisible();
    await shot(admin, '28-users');
    await section(admin, 'Журнал');
    await expect(button(admin, 'Оновити')).toBeVisible();

    // 11. Offline: the badge appears after 2 minutes without the server
    await board.goOffline();
    await expect(board.page.getByText(/Офлайн з \d\d:\d\d/)).toBeVisible({ timeout: 200_000 });
    await shot(board.page, '29-board-offline');
    await board.context.close();
  } finally {
    await browser.close();
    await stack.stop();
  }
}

await main();

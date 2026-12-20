// P3.8/P3.9: the device column (platform, APK version), screen groups, the group filter and bulk
// actions from the keyboard; a screenshot at 375 px.
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { adminApi, pairingCode } from './support/admin-api.js';
import { loginGate } from './support/login-gate.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';

const shots = path.resolve(import.meta.dirname, '..', 'docs', 'screenshots');
const RUN = Date.now().toString(36);

test('screen groups: the app reports its version; group, filter, move and unpair in bulk', async ({
  page: admin,
  browser,
}) => {
  const api = await adminApi(process.env.E2E_ADMIN_URL!, process.env.E2E_ADMIN_URL!);
  // The Android wrapper is the same page with its own marker and version in the user agent.
  const tv = await browser.newContext({
    locale: 'uk-UA',
    userAgent: 'Mozilla/5.0 (Linux; Android 11) MedTabloTV/1 MedTabloApp/0.2.0',
  });
  const board = await tv.newPage();
  const name = `Група-екран ${RUN}`;
  const groupName = `Хол ${RUN}`;
  let id = '';
  try {
    await board.goto(process.env.E2E_PLAYER_URL!);
    id = await api.pair(await pairingCode(board), name, await api.floorId(1));
    await expect(board.locator('.pair-code')).toBeHidden();

    await admin.setViewportSize({ width: 1280, height: 900 });
    await admin.goto(process.env.E2E_CABINET_URL!);
    await admin.getByLabel('Логін').fill(ADMIN_LOGIN);
    await admin.getByLabel('Пароль').fill(ADMIN_PASSWORD);
    await loginGate();
    await admin.getByRole('button', { name: 'Увійти' }).click();
    await admin.getByRole('link', { name: 'Екрани' }).click();
    const row = admin.getByRole('row', { name: new RegExp(name) });
    // The first heartbeat comes within 30 s; the list polls every 20 s.
    await expect(row).toContainText('Android · APK 0.2.0', { timeout: 45_000 });

    await admin.getByRole('button', { name: 'Групи екранів' }).click();
    const newName = admin.getByLabel('Назва нової групи');
    await newName.fill(groupName);
    await newName.press('Enter');
    await expect(admin.getByLabel(`Назва групи «${groupName}»`)).toBeVisible();

    await admin.getByRole('checkbox', { name: `Вибрати: ${name}` }).press('Space');
    const bar = admin.getByRole('group', { name: 'Дії з вибраними екранами' });
    await bar.getByLabel('Група для вибраних').selectOption({ label: groupName });
    await bar.getByRole('button', { name: 'Змінити групу' }).press('Enter');
    await expect(row).toContainText(`Група: ${groupName}`);

    await admin.getByLabel('Показати групу').selectOption({ label: groupName });
    await expect(admin.getByRole('row')).toHaveCount(2); // the header and this screen

    await admin.getByRole('checkbox', { name: 'Вибрати всі' }).press('Space');
    await bar.getByLabel('Поверх для вибраних').selectOption(await api.floorId(2));
    await admin.screenshot({ path: path.join(shots, 'screens-groups.png'), fullPage: true });
    expect((await new AxeBuilder({ page: admin }).analyze()).violations.map((v) => v.id)).toEqual(
      [],
    );
    await bar.getByRole('button', { name: 'Перенести вибрані' }).press('Enter');
    await expect(row).toContainText('Поверх 2');

    await admin.setViewportSize({ width: 375, height: 812 });
    await admin.getByRole('checkbox', { name: 'Вибрати всі' }).check();
    await expect(bar).toBeVisible();
    const overflow = await admin.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await admin.screenshot({ path: path.join(shots, 'screens-groups-375.png'), fullPage: true });

    await bar.getByRole('button', { name: 'Відв’язати вибрані' }).press('Enter');
    const dialog = admin.getByRole('alertdialog');
    await expect(dialog.getByRole('button', { name: 'Скасувати' })).toBeFocused();
    await dialog.getByRole('button', { name: 'Відв’язати', exact: true }).click();
    await expect(row).toContainText('Не підключено');
    await expect(board.locator('.pair-code')).toBeVisible({ timeout: 15_000 });

    await admin.getByRole('button', { name: `Видалити групу: ${groupName}` }).click();
    await admin
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Видалити', exact: true })
      .click();
    await expect(row).not.toContainText('Група:');
  } finally {
    if (id) await api.deleteScreen(id);
    await api.dispose();
    await tv.close();
  }
});

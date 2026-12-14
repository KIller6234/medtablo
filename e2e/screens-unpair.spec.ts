// P1.17: "Відв'язати" keeps the screen row, resets the token; the TV shows a NEW 6-digit code.
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { adminApi, pairingCode } from './support/admin-api.js';
import { loginGate } from './support/login-gate.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';

const shots = path.resolve(import.meta.dirname, '..', 'docs', 'screenshots');
const adminUrl = () => process.env.E2E_ADMIN_URL!;
const cabinetUrl = () => process.env.E2E_CABINET_URL!;
const playerUrl = () => process.env.E2E_PLAYER_URL!;

test('unpair: the TV gets a new code, the row stays as "Не підключено", delete is separate', async ({
  page: admin,
  browser,
}) => {
  const name = `Відв’язування ${Date.now()}`;
  const api = await adminApi(adminUrl(), adminUrl());
  const tv = await browser.newContext({ locale: 'uk-UA' });
  const board = await tv.newPage();
  try {
    await board.goto(playerUrl());
    const firstCode = await pairingCode(board);
    const floorId = await api.floorId(1);
    const id = await api.pair(firstCode, name, floorId);
    await expect(board.locator('.pair-code')).toBeHidden();

    await admin.goto(cabinetUrl());
    await admin.getByLabel('Логін').fill(ADMIN_LOGIN);
    await admin.getByLabel('Пароль').fill(ADMIN_PASSWORD);
    await loginGate();
    await admin.getByRole('button', { name: 'Увійти' }).click();
    await admin.getByRole('link', { name: 'Екрани' }).click();
    const row = admin.getByRole('row', { name: new RegExp(name) });
    await expect(row).toBeVisible();

    // Keyboard: focus the button, Enter opens the dialog, focus starts on "Скасувати".
    const unpairBtn = row.getByRole('button', { name: `Відв’язати: ${name}` });
    await unpairBtn.focus();
    await admin.keyboard.press('Enter');
    const dialog = admin.getByRole('alertdialog');
    await expect(dialog).toContainText('покаже новий 6-значний код');
    await expect(dialog.getByRole('button', { name: 'Скасувати' })).toBeFocused();
    await admin.screenshot({ path: path.join(shots, 'screens-unpair-dialog.png') });
    const axe = await new AxeBuilder({ page: admin })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(axe.violations.map((v) => v.id)).toEqual([]);

    // Cancel changes nothing.
    await admin.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(unpairBtn).toBeFocused();
    await expect(board.locator('.pair-code')).toBeHidden();

    // Confirm.
    await unpairBtn.click();
    const done = admin.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith(`/api/screens/${id}/unpair`),
    );
    await admin
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Відв’язати', exact: true })
      .click();
    expect((await done).status()).toBe(200);

    // The row stays: name kept, "not connected", no unpair button, delete still there.
    await expect(row.getByText('Не підключено')).toBeVisible();
    await expect(row.getByText('Очікує нового підключення')).toBeVisible();
    await expect(row.getByRole('button', { name: /^Відв’язати:/ })).toHaveCount(0);
    await expect(row.getByRole('button', { name: `Видалити: ${name}` })).toBeVisible();
    await admin.screenshot({ path: path.join(shots, 'screens-unpaired-row.png') });

    // The TV shows a NEW code (the old token is dead), within the realtime budget.
    await expect(board.locator('.pair-code')).toBeVisible({ timeout: 15_000 });
    const secondCode = await pairingCode(board);
    expect(secondCode).toMatch(/^\d{6}$/);
    expect(secondCode).not.toBe(firstCode);
    await board.screenshot({ path: path.join(shots, 'screens-unpair-tv-new-code.png') });

    // The new code connects as a NEW screen; the old row can be deleted on its own.
    const newId = await api.pair(secondCode, `Новий ${Date.now()}`, floorId);
    await expect(board.locator('.pair-code')).toBeHidden();
    await row.getByRole('button', { name: `Видалити: ${name}` }).click();
    await admin
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Видалити', exact: true })
      .click();
    await expect(row).toHaveCount(0);
    await api.deleteScreen(newId);
  } finally {
    await tv.close();
    await api.dispose();
  }
});

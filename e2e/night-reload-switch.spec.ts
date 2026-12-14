// R1.8b: the admin switch "Нічне оновлення табло" on the "Вигляд" tab: on by default, saved at once,
// reaches the server; screenshot for the docs.
//
// Run: LD_LIBRARY_PATH=$HOME/pwlibs/root/usr/lib/x86_64-linux-gnu npx playwright test --project=chromium e2e/night-reload-switch.spec.ts
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { adminApi } from './support/admin-api.js';
import { loginGate } from './support/login-gate.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';

const shots = path.resolve(import.meta.dirname, '..', 'docs', 'screenshots');

test('admin switches the nightly reload off and on', async ({ page }) => {
  const api = await adminApi(process.env.E2E_API_URL!, process.env.E2E_ADMIN_URL!);
  const read = async () =>
    ((await (await api.ctx.get('/api/settings/lang-rotation')).json()) as { nightReload: boolean })
      .nightReload;
  try {
    await api.ctx.put('/api/settings/lang-rotation', { data: { nightReload: true } });
    await page.goto(process.env.E2E_CABINET_URL!);
    await page.getByLabel('Логін').fill(ADMIN_LOGIN);
    await page.getByLabel('Пароль').fill(ADMIN_PASSWORD);
    await loginGate();
    await page.getByRole('button', { name: 'Увійти' }).click();
    await page.getByRole('link', { name: 'Вигляд' }).click();
    const box = page.getByRole('checkbox', { name: 'Нічне оновлення табло' });
    await expect(box).toBeEnabled();
    await expect(box).toBeChecked();
    await box.focus();
    await page.keyboard.press('Space');
    await expect(page.getByText(/Нічне оновлення табло вимкнено/)).toBeVisible();
    expect(await read()).toBe(false);
    await box.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(shots, 'night-reload-switch.png') });
    await page.keyboard.press('Space');
    await expect(page.getByText(/Нічне оновлення табло увімкнено/)).toBeVisible();
    expect(await read()).toBe(true);
  } finally {
    await api.ctx
      .put('/api/settings/lang-rotation', { data: { nightReload: true } })
      .catch(() => {});
    await api.dispose();
  }
});

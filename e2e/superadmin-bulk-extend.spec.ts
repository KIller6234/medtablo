// ДП-8: the owner extends the access of a group of clients at once; closed and unserved clients are
// skipped with a reason. The platform journal is immutable, so every name carries a run suffix.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { base32Decode, totpCode, totpStep } from '../apps/server/src/platform/totp.js';
import { PLATFORM_KEY_SECRET } from './support/stack.js';
import { loginGate } from './support/login-gate.js';
import { stepUpViaApi } from './support/step-up.js';

const root = path.resolve(import.meta.dirname, '..');
const RUN = Date.now().toString(36);
const EMAIL = `bulk-owner-${RUN}@platform.example`;
const PASSWORD = 'e2e-platform-password';
const PREFIX = `Масова ${RUN}`;

function createUser(role: 'owner' | 'manager', email: string): string {
  const out = execFileSync(
    process.execPath,
    ['--import', 'tsx', 'apps/server/src/platform-user-cli.ts', email, 'Оператор', role],
    {
      cwd: root,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        DATABASE_URL: process.env.E2E_DATABASE_URL,
        PLATFORM_KEY_SECRET,
        PLATFORM_USER_PASSWORD: PASSWORD,
      },
    },
  );
  const secret = /Secret: ([A-Z2-7]+)/.exec(out)?.[1];
  if (!secret) throw new Error('the command printed no secret');
  return secret;
}

async function signIn(page: Page, email: string, secret: string) {
  await page.goto(process.env.E2E_PLATFORM_URL!);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Пароль').fill(PASSWORD);
  await page
    .getByLabel('Код із застосунку')
    .fill(totpCode(base32Decode(secret), totpStep(Date.now())));
  await loginGate();
  await page.keyboard.press('Enter');
  // The landing section is not the point of this spec: signed in means the sign-out button.
  await expect(page.getByRole('button', { name: 'Вийти' })).toBeVisible();
}

/** Calls the platform API from the signed-in page (cookie and Origin are the browser's own). */
const api = (page: Page, method: string, url: string, body: unknown) =>
  page.evaluate(
    async ([m, u, b]) => {
      const res = await fetch(u as string, {
        method: m as string,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(b),
      });
      return { status: res.status, body: (await res.json()) as Record<string, string> };
    },
    [method, url, body] as const,
  );

const grant = (endsOn: string | null, status: 'trial' | 'active' = 'active') => ({
  productCode: 'medical',
  planId: null,
  kind: endsOn ? 'subscription' : 'no_subscription',
  status,
  startsOn: '2026-12-01',
  endsOn,
  limits: { screens: 2, branches: 1, users: 2 },
  options: [],
  branchIds: [],
  priceKop: 0,
  discountPct: 0,
  note: '',
  reason: 'e2e setup',
});

test('bulk extension: partial success, reasons, keyboard, manager has no button', async ({
  page,
  browser,
}) => {
  const secret = createUser('owner', EMAIL);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, EMAIL, secret);

  // ADR 0038: closing an access and the bulk change need a fresh code; one step-up covers both.
  await stepUpViaApi(page, secret);

  const made: Record<string, string> = {};
  for (const key of ['alpha', 'beta', 'closed', 'bare', 'trial']) {
    const res = await api(page, 'POST', '/api/platform/clients', {
      name: `${PREFIX} ${key}`,
      region: 10,
      reason: 'e2e setup',
    });
    expect(res.status).toBe(201);
    made[key] = res.body.id!;
  }
  for (const [key, end] of [
    ['alpha', '2099-01-31'],
    ['beta', '2099-03-31'],
    ['closed', '2099-01-31'],
    ['trial', '2099-01-31'],
  ] as const) {
    const res = await api(
      page,
      'POST',
      `/api/platform/clients/${made[key]}/entitlements`,
      grant(end, key === 'trial' ? 'trial' : 'active'),
    );
    expect(res.status).toBe(201);
    if (key === 'closed') {
      const closed = await api(
        page,
        'POST',
        `/api/platform/clients/${made.closed}/entitlements/${res.body.id}/close`,
        { confirmName: `${PREFIX} closed`, reason: 'e2e setup' },
      );
      expect(closed.status).toBe(200);
    }
  }

  await page.goto(`${process.env.E2E_PLATFORM_URL!}#/clients?search=${encodeURIComponent(PREFIX)}`);
  await expect(page.getByRole('link', { name: `${PREFIX} alpha` })).toBeVisible();
  const bulkButton = page.getByRole('button', { name: /Продовжити вибраним/ });
  await expect(bulkButton).toHaveAttribute('aria-disabled', 'true');
  await expect(bulkButton).toHaveAttribute('data-unavailable', 'true');

  // A mouse click on the checkbox chooses the row: the stretched link of the row must not take it.
  const alphaBox = page.getByRole('checkbox', { name: `Вибрати клієнта: ${PREFIX} alpha` });
  await alphaBox.click();
  await expect(page).toHaveURL(/#\/clients\?search=/);
  await expect(page.getByText('Вибрано: 1', { exact: true })).toBeVisible();
  await expect(bulkButton).not.toHaveAttribute('data-unavailable', 'true');
  // The same through the tap area around the box (the label), and the second click clears it.
  await alphaBox.locator('xpath=ancestor::label').click({ position: { x: 1, y: 1 } });
  await expect(page).toHaveURL(/#\/clients\?search=/);
  await expect(page.getByText('Вибрано: 0', { exact: true })).toBeVisible();

  // Select all five by keyboard (the header checkbox), open the dialog.
  const all = page.getByRole('checkbox', { name: 'Вибрати всіх на сторінці' });
  await all.focus();
  await page.keyboard.press('Space');
  await expect(bulkButton).toHaveText('Продовжити вибраним (5)');
  await bulkButton.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toHaveAccessibleName('Продовжити доступ вибраним клієнтам');
  await expect(dialog.getByLabel('Продукт')).toBeFocused();
  await expect(dialog.getByLabel('Включити trial')).not.toBeChecked();
  await dialog.getByLabel('3 місяці').check();
  await dialog.getByLabel('Коментар').fill(`Груповий рахунок ${RUN}`);
  expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);
  await page.screenshot({
    path: path.join(root, 'docs/screenshots/superadmin-bulk-extend-form.png'),
  });
  // Without the confirmation nothing is sent.
  await dialog.getByRole('button', { name: 'Продовжити', exact: true }).click();
  await expect(dialog.getByText('Поставте позначку підтвердження')).toBeVisible();
  await dialog.getByLabel('Підтверджую продовження для цих клієнтів').check();
  await dialog.getByRole('button', { name: 'Продовжити', exact: true }).click();

  const result = dialog.getByRole('region', { name: 'Результат продовження' });
  await expect(result).toBeVisible();
  const row = (key: string) => result.getByRole('row', { name: new RegExp(`${PREFIX} ${key}`) });
  await expect(row('alpha')).toContainText('Продовжено до 30.04.2099');
  await expect(row('beta')).toContainText('Продовжено до 30.06.2099');
  await expect(row('closed')).toContainText('Пропущено: Доступ закрито остаточно');
  await expect(row('bare')).toContainText('Пропущено: Немає доступу до цього продукту');
  await expect(row('trial')).toContainText('Пропущено: Тріал пропущено');
  await expect(dialog).toContainText('Продовжено: 2, пропущено: 3');
  expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);
  await page.screenshot({ path: path.join(root, 'docs/screenshots/superadmin-bulk-extend.png') });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // The list shows the new end; the journal of the client has the row.
  await expect(page.getByRole('row', { name: new RegExp(`${PREFIX} alpha`) })).toContainText(
    '30.04.2099',
  );
  const history = await api(
    page,
    'GET',
    `/api/platform/clients/${made.alpha}/history?page=1`,
    undefined,
  );
  expect(JSON.stringify(history.body)).toContain(`Груповий рахунок ${RUN}`);

  // A manager sees no way to do it, and the server refuses the call too.
  const managerEmail = `bulk-manager-${RUN}@platform.example`;
  const managerSecret = createUser('manager', managerEmail);
  const other = await browser.newContext();
  const managerPage = await other.newPage();
  await signIn(managerPage, managerEmail, managerSecret);
  await managerPage.goto(
    `${process.env.E2E_PLATFORM_URL!}#/clients?search=${encodeURIComponent(PREFIX)}`,
  );
  await expect(managerPage.getByRole('link', { name: `${PREFIX} alpha` })).toBeVisible();
  await expect(managerPage.getByRole('checkbox')).toHaveCount(0);
  await expect(managerPage.getByRole('button', { name: /Продовжити вибраним/ })).toHaveCount(0);
  const refused = await api(managerPage, 'POST', '/api/platform/entitlements/bulk-extend', {
    requestId: crypto.randomUUID(),
    clientIds: [made.alpha],
    productCode: 'medical',
    months: 1,
    reason: 'x',
  });
  expect(refused.status).toBe(403);
  await other.close();
});

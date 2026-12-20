// Task P6.7 (ADR 0043): the administrator creates a read-only API key in the cabinet, a third-party
// system reads the schedule with it, a rotation stops the old key at once.
//
// Run: LD_LIBRARY_PATH=$HOME/pwlibs/root/usr/lib/x86_64-linux-gnu npx playwright test --project=chromium e2e/api-key.spec.ts
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { loginGate } from './support/login-gate.js';
import {
  createSecondOrg,
  ORG2_LOGIN,
  ORG2_PASSWORD,
  type SecondOrg,
} from './support/second-org.js';

const shots = path.resolve(import.meta.dirname, '..', 'docs', 'screenshots');
const SUFFIX = '_apikey';
let org: SecondOrg;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  org = await createSecondOrg(3, SUFFIX);
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    await db.entitlement.create({
      data: {
        organizationId: org.id,
        productCode: 'medical',
        limits: { screens: 5, branches: 5, users: 5 },
        options: ['api'],
        startsAt: new Date(Date.now() - 86_400_000),
        endsAt: new Date(Date.now() + 30 * 86_400_000),
        status: 'active',
        createdBy: 'system',
      },
    });
  } finally {
    await db.$disconnect();
  }
});
test.afterAll(async () => {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    await db.apiKey.deleteMany({ where: { organizationId: org.id } });
    await db.entitlement.deleteMany({ where: { organizationId: org.id } });
  } finally {
    await db.$disconnect();
  }
  await org.remove();
});

const read = (key: string) =>
  fetch(`${process.env.E2E_API_URL!}/api/public/v1/schedule`, {
    headers: { authorization: `Bearer ${key}` },
  });

test('create, read, rotate, revoke', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await loginGate();
  await page.goto(process.env.E2E_CABINET_URL!);
  await page.getByLabel('Логін').fill(`${ORG2_LOGIN}${SUFFIX}`);
  await page.getByLabel('Пароль').fill(ORG2_PASSWORD);
  await page.getByRole('button', { name: 'Увійти' }).click();
  await page.getByRole('link', { name: 'API-ключ' }).click();
  await page.getByLabel('Назва ключа (для себе)').fill('Облікова система');
  await page.getByRole('button', { name: 'Створити ключ' }).click();
  const field = page.getByLabel(/Ключ \(показується один раз\)/);
  const key = await field.inputValue();
  expect(key).toMatch(/^mtk_[A-Za-z0-9_-]{43}$/);
  await expect(page.getByLabel('Приклад запиту')).toHaveValue(/Authorization: Bearer mtk_/);
  await page.screenshot({ path: path.join(shots, 'api-key-cabinet.png'), fullPage: true });
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual(
    [],
  );

  const ok = await read(key);
  expect(ok.status).toBe(200);
  const body = (await ok.json()) as { branches: unknown[] };
  expect(body.branches.length).toBeGreaterThan(0);

  await page.getByRole('button', { name: 'Закрити' }).click();
  await expect(page.getByText(key)).toHaveCount(0);
  await page.getByRole('button', { name: 'Замінити ключ' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Замінити ключ' }).click();
  const fresh = await page.getByLabel(/Ключ \(показується один раз\)/).inputValue();
  expect(fresh).not.toBe(key);
  expect((await read(key)).status).toBe(401);
  expect((await read(fresh)).status).toBe(200);

  await page.getByRole('button', { name: 'Закрити' }).click();
  await page.getByRole('button', { name: 'Відкликати' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Відкликати' }).click();
  await expect(page.getByText('Ключів ще немає.')).toBeVisible();
  expect((await read(fresh)).status).toBe(401);
});

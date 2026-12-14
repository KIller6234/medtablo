// R1.3: a returning client whose new access has not started yet: the cabinet is view-only and the
// banner says when the access begins; a write is refused by the server too.
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { loginGate } from './support/login-gate.js';
import { createSecondOrg, ORG2_LOGIN, ORG2_PASSWORD } from './support/second-org.js';

const root = path.resolve(import.meta.dirname, '..');
const RUN = Date.now().toString(36);
const SUFFIX = `-nost${RUN}`;
const DAY = 86_400_000;

test.beforeAll(async () => {
  const org = await createSecondOrg(7, SUFFIX);
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    const base = {
      organizationId: org.id,
      productCode: 'medical',
      limits: { screens: 5, branches: 5, users: 5 },
      createdBy: 'system',
    };
    await db.entitlement.create({
      data: {
        ...base,
        status: 'closed',
        startsAt: new Date(Date.now() - 120 * DAY),
        endsAt: new Date(Date.now() - 60 * DAY),
      },
    });
    await db.entitlement.create({
      data: {
        ...base,
        status: 'active',
        startsAt: new Date(Date.now() + 10 * DAY),
        endsAt: new Date(Date.now() + 100 * DAY),
      },
    });
  } finally {
    await db.$disconnect();
  }
});

async function signIn(admin: Page) {
  await admin.goto(process.env.E2E_CABINET_URL!);
  await admin.getByLabel('Логін').fill(`${ORG2_LOGIN}${SUFFIX}`);
  await admin.getByLabel('Пароль').fill(ORG2_PASSWORD);
  await loginGate();
  await admin.getByLabel('Пароль').press('Enter');
  await expect(admin.getByRole('navigation', { name: 'Розділи' })).toBeVisible();
}

test('not started after closed: banner with the date, writes refused', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page);
  const banner = page.getByRole('region', { name: 'Статус доступу' });
  await expect(banner).toContainText('Доступ почнеться');
  await expect(banner).toContainText('лише для перегляду');
  await page.goto(`${process.env.E2E_CABINET_URL!}#/floors`);
  await expect(page.getByRole('table', { name: 'Поверхи закладу' })).toBeVisible();
  const refused = await page.evaluate(async () => {
    const res = await fetch('/api/floors', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ number: 9, name: 'X' }),
    });
    return { status: res.status, body: (await res.json()) as { error: { code: string } } };
  });
  expect(refused.status).toBe(403);
  expect(refused.body.error.code).toBe('access_not_started');
  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(axe.violations).toEqual([]);
  await page.screenshot({
    path: path.join(root, 'docs/screenshots/access-not-started-cabinet.png'),
  });
});

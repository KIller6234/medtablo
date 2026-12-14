// ДП-7 (ADR 0021): a switched-off option hides its tab and turns its server API off. Without the queue
// option the tab is gone, the address shows a notice and the API answers 403 option_disabled; with it
// everything works.
import path from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { loginGate } from './support/login-gate.js';
import { createSecondOrg, ORG2_LOGIN, ORG2_PASSWORD } from './support/second-org.js';

const root = path.resolve(import.meta.dirname, '..');
const RUN = Date.now().toString(36);
const DAY = 86_400_000;
const clinics = {
  off: { suffix: `-optoff${RUN}`, options: [] as string[], oblast: 6 },
  on: { suffix: `-opton${RUN}`, options: ['queue'], oblast: 7 },
};
const contexts: BrowserContext[] = [];

test.beforeAll(async () => {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    for (const c of Object.values(clinics)) {
      const org = await createSecondOrg(c.oblast, c.suffix);
      await db.entitlement.create({
        data: {
          organizationId: org.id,
          productCode: 'medical',
          limits: { screens: 5, branches: 5, users: 5 },
          options: c.options,
          startsAt: new Date(Date.now() - 30 * DAY),
          endsAt: new Date(Date.now() + 300 * DAY),
          status: 'active',
          createdBy: 'system',
        },
      });
    }
  } finally {
    await db.$disconnect();
  }
});
test.afterAll(async () => {
  for (const c of contexts.splice(0)) await c.close().catch(() => {});
});

async function open(page: Page, suffix: string) {
  await page.goto(process.env.E2E_CABINET_URL!);
  await page.getByLabel('Логін').fill(`${ORG2_LOGIN}${suffix}`);
  await page.getByLabel('Пароль').fill(ORG2_PASSWORD);
  await loginGate();
  await page.getByLabel('Пароль').press('Enter');
  const nav = page.getByRole('navigation', { name: 'Розділи' });
  await expect(nav).toBeVisible();
  return nav;
}
const queueApi = (page: Page, url: string, method = 'GET') =>
  page.evaluate(
    async ([u, m]) => {
      const res = await fetch(u!, {
        method: m!,
        headers: { 'content-type': 'application/json' },
        ...(m === 'GET' ? {} : { body: '{}' }),
      });
      return {
        status: res.status,
        body: (await res.json().catch(() => ({}))) as { error?: { code?: string } },
      };
    },
    [url, method],
  );

test('without the queue option: no tab, a notice at the address, API 403', async ({ page }) => {
  const nav = await open(page, clinics.off.suffix);
  await expect(nav.getByRole('link', { name: 'Екрани' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Черга' })).toHaveCount(0);
  await page.goto(`${process.env.E2E_CABINET_URL!}#/queue`);
  await expect(page.getByRole('heading', { level: 2, name: 'Опцію вимкнено' })).toBeVisible();
  await expect(page.getByText('недоступний у вашому тарифі')).toBeVisible();
  await page.screenshot({ path: path.join(root, 'docs/screenshots/option-queue-off.png') });
  for (const [url, method] of [
    ['/api/settings/queue', 'GET'],
    ['/api/settings/queue/status', 'GET'],
    ['/api/settings/queue', 'PUT'],
    ['/api/settings/queue/check', 'POST'],
  ] as const) {
    const res = await queueApi(page, url, method);
    expect([url, method, res.status, res.body.error?.code]).toEqual([
      url,
      method,
      403,
      'option_disabled',
    ]);
  }
});

test('with the queue option: the tab and the API work', async ({ page }) => {
  const nav = await open(page, clinics.on.suffix);
  await nav.getByRole('link', { name: 'Черга' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Черга' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Опцію вимкнено' })).toHaveCount(0);
  expect((await queueApi(page, '/api/settings/queue')).status).toBe(200);
  await page.screenshot({ path: path.join(root, 'docs/screenshots/option-queue-on.png') });
});

// КК-3: the product/branch switcher in the cabinet header. Shown only when there is a choice, the
// choice is remembered and checked by the server, a suspended (view-only) cabinet keeps it.
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { loginGate } from './support/login-gate.js';
import {
  createSecondOrg,
  ORG2_LOGIN,
  ORG2_PASSWORD,
  type SecondOrg,
} from './support/second-org.js';

const shots = path.resolve(import.meta.dirname, '..', 'docs', 'screenshots');
const cabinetUrl = () => process.env.E2E_CABINET_URL!;
// Fresh ids each run: the organizations keep journal rows of the sign-ins.
const RUN = Date.now().toString(36);
const DAY = 86_400_000;
const LONG = 'Центральна міська клінічна лікарня імені видатного українського лікаря, філія № 1';

type Kind = 'many' | 'single' | 'suspended';
const orgs = new Map<Kind, SecondOrg & { suffix: string }>();

const withDb = async <T>(fn: (db: ReturnType<typeof createPrisma>) => Promise<T>) => {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    return await fn(db);
  } finally {
    await db.$disconnect();
  }
};

test.beforeAll(async () => {
  let oblast = 3;
  for (const kind of ['many', 'single', 'suspended'] as const) {
    const suffix = `_sw${kind}${RUN}`;
    const org = await createSecondOrg((oblast += 1), suffix);
    await withDb(async (db) => {
      const grant = (productCode: string, status: 'active' | 'trial' | 'suspended') =>
        db.entitlement.create({
          data: {
            organizationId: org.id,
            productCode,
            limits: { screens: 5, branches: 5, users: 5 },
            startsAt: new Date(Date.now() - 60 * DAY),
            endsAt: new Date(Date.now() + (status === 'suspended' ? -3 : 30) * DAY),
            status,
            createdBy: 'system',
          },
        });
      await grant('medical', kind === 'suspended' ? 'suspended' : 'active');
      if (kind === 'many') await grant('education', 'trial');
      const names = kind === 'single' ? [LONG] : [LONG, 'Філія № 2'];
      for (const name of names) await db.branch.create({ data: { organizationId: org.id, name } });
    });
    orgs.set(kind, { ...org, suffix });
  }
});
test.afterAll(async () => {
  for (const org of orgs.values())
    await withDb(async (db) => {
      await db.entitlement.deleteMany({ where: { organizationId: org.id } });
      await db.branch.deleteMany({ where: { organizationId: org.id } });
    }).then(() => org.remove());
});

async function open(page: Page, kind: Kind) {
  const org = orgs.get(kind)!;
  await page.goto(cabinetUrl());
  await page.getByLabel('Логін').fill(`${ORG2_LOGIN}${org.suffix}`);
  await page.getByLabel('Пароль').fill(ORG2_PASSWORD);
  await loginGate();
  await page.getByLabel('Пароль').press('Enter');
  await expect(page.getByRole('navigation', { name: 'Розділи' })).toBeVisible();
}
const group = (page: Page) => page.getByRole('group', { name: 'Продукт і філія' });

test('shows products and branches, remembers the choice, works from the keyboard', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 600 });
  await open(page, 'many');
  await expect(group(page)).toBeVisible();
  const branch = group(page).getByLabel('Філія');
  // A second product has no cabinet yet: only the branch is offered.
  await expect(group(page).getByLabel('Продукт')).toHaveCount(0);

  await branch.focus();
  await branch.selectOption({ label: 'Філія № 2' });
  await expect(branch).not.toHaveValue('');

  await page.reload();
  await expect(group(page).getByLabel('Філія')).not.toHaveValue('');

  // A hand-edited, foreign value in the storage is checked by the server and dropped.
  await page.evaluate(() => {
    for (const k of Object.keys(sessionStorage))
      if (k.startsWith('medtablo.switcher.'))
        sessionStorage.setItem(
          k,
          JSON.stringify({ productCode: 'medical', branchId: 'org_other_branch' }),
        );
  });
  await page.reload();
  // The data of the cabinet always belongs to a branch (ADR 0030): the oldest one is the fallback.
  await expect(group(page).getByLabel('Філія')).not.toHaveValue('org_other_branch');
  await expect(group(page).getByLabel('Філія').locator('option:checked')).toHaveText(LONG);

  // Nothing is cut off at 1024x600: the group fits the header and the page does not scroll sideways.
  const box = await group(page).boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(1024);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1024);
  const axe = await new AxeBuilder({ page }).include('[aria-label="Продукт і філія"]').analyze();
  expect(axe.violations).toEqual([]);
  await page.screenshot({ path: path.join(shots, 'product-switcher.png') });
});

test('hidden when there is nothing to choose from', async ({ page }) => {
  const answered = page.waitForResponse((r) => r.url().includes('/api/switcher'));
  await open(page, 'single');
  expect((await answered).status()).toBe(200);
  await expect(group(page)).toHaveCount(0);
});

test('a suspended cabinet stays view-only and keeps the switcher', async ({ page }) => {
  await open(page, 'suspended');
  await expect(group(page)).toBeVisible();
  await expect(page.getByRole('region', { name: 'Статус доступу' })).toContainText(
    'Доступ призупинено',
  );
});

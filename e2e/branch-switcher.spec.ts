// R2.3 (ADR 0030): the branch switcher of the cabinet filters floors and doctors, the choice
// survives a reload, and a branch of another clinic is refused by the server.
import { expect, test, type Page } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { loginGate } from './support/login-gate.js';
import {
  createSecondOrg,
  ORG2_LOGIN,
  ORG2_PASSWORD,
  type SecondOrg,
} from './support/second-org.js';

const cabinetUrl = () => process.env.E2E_CABINET_URL!;
// Fresh ids each run: the organization keeps journal rows of the sign-ins.
const RUN = Date.now().toString(36);
const SUFFIX = `_brsw${RUN}`;
const DAY = 86_400_000;
const FIRST = 'Головна філія';
const SECOND = 'Друга філія';
const D1 = 'Перший-ЛікарГоловної';
const D2 = 'Другий-ЛікарДругої';
const FLOOR2_NAME = 'ПоверхДругоїФілії';

let org: SecondOrg;
const withDb = async <T>(fn: (db: ReturnType<typeof createPrisma>) => Promise<T>) => {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    return await fn(db);
  } finally {
    await db.$disconnect();
  }
};

test.beforeAll(async () => {
  org = await createSecondOrg(8, SUFFIX);
  await withDb(async (db) => {
    await db.entitlement.create({
      data: {
        organizationId: org.id,
        productCode: 'medical',
        limits: { screens: 5, branches: 5, users: 5 },
        startsAt: new Date(Date.now() - 60 * DAY),
        endsAt: new Date(Date.now() + 30 * DAY),
        status: 'active',
        createdBy: 'system',
      },
    });
    const first = await db.branch.create({ data: { organizationId: org.id, name: FIRST } });
    await new Promise((r) => setTimeout(r, 10));
    const second = await db.branch.create({ data: { organizationId: org.id, name: SECOND } });
    // The floor of createSecondOrg (number 1) is assigned to the first branch, as the backfill does.
    await db.floor.updateMany({ where: { organizationId: org.id }, data: { branchId: first.id } });
    const floor1 = await db.floor.findFirstOrThrow({ where: { organizationId: org.id } });
    const floor2 = await db.floor.create({
      data: { organizationId: org.id, number: 2, name: FLOOR2_NAME, branchId: second.id },
    });
    const doctor = (name: string, floorId: string, branchId: string) =>
      db.doctor.create({
        data: {
          organizationId: org.id,
          floorId,
          branchId,
          spec: 'Терапевт',
          name,
          cabinet: '1',
          hours: ['08:00–14:00', '', '', '', ''],
        },
      });
    await doctor(D1, floor1.id, first.id);
    await doctor(D2, floor2.id, second.id);
  });
});
test.afterAll(async () => {
  await withDb(async (db) => {
    await db.entitlement.deleteMany({ where: { organizationId: org.id } });
    await db.doctor.deleteMany({ where: { organizationId: org.id } });
    await db.floor.deleteMany({ where: { organizationId: org.id } });
    await db.branch.deleteMany({ where: { organizationId: org.id } });
  });
  await org.remove();
});

async function signIn(page: Page) {
  await page.goto(cabinetUrl());
  await page.getByLabel('Логін').fill(`${ORG2_LOGIN}${SUFFIX}`);
  await page.getByLabel('Пароль').fill(ORG2_PASSWORD);
  await loginGate();
  await page.getByLabel('Пароль').press('Enter');
  await expect(page.getByRole('navigation', { name: 'Розділи' })).toBeVisible();
}
const branchSelect = (page: Page) =>
  page.getByRole('group', { name: 'Продукт і філія' }).getByLabel('Філія');

test('floors and doctors follow the selected branch and the choice survives a reload', async ({
  page,
}) => {
  await signIn(page);
  await expect(branchSelect(page).locator('option:checked')).toHaveText(FIRST);

  await page.goto(`${cabinetUrl()}#/floors`);
  await expect(page.getByRole('heading', { name: 'Поверхи', level: 1 })).toBeVisible();
  await expect(page.getByText(FLOOR2_NAME)).toHaveCount(0);

  await branchSelect(page).selectOption({ label: SECOND });
  await expect(page.getByText(FLOOR2_NAME)).toBeVisible();

  await page.goto(`${cabinetUrl()}#/schedule`);
  await expect(page.getByText(D2).first()).toBeVisible();
  await expect(page.getByText(D1)).toHaveCount(0);

  await page.reload();
  await expect(branchSelect(page).locator('option:checked')).toHaveText(SECOND);
  await expect(page.getByText(D2).first()).toBeVisible();
  await expect(page.getByText(D1)).toHaveCount(0);

  await branchSelect(page).selectOption({ label: FIRST });
  await expect(page.getByText(D1).first()).toBeVisible();
  await expect(page.getByText(D2)).toHaveCount(0);
});

test('the server refuses a branch of another clinic and an unknown one', async ({ page }) => {
  await signIn(page);
  const foreign = await withDb(async (db) => {
    const other = await db.organization.findFirstOrThrow({ where: { id: { not: org.id } } });
    return db.branch.create({ data: { organizationId: other.id, name: 'foreign-e2e' } });
  });
  try {
    for (const id of [foreign.id, 'no-such-branch']) {
      const res = await page.request.get(new URL('/api/floors', cabinetUrl()).href, {
        headers: { 'x-branch-id': id },
      });
      expect(res.status(), id).toBe(400);
      expect((await res.json()).error.code).toBe('branch_not_found');
    }
  } finally {
    await withDb((db) => db.branch.delete({ where: { id: foreign.id } }));
  }
});

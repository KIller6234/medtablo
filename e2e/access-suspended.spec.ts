// ДП-4 (ADR 0021): the cabinet of a trial, lapsed, suspended and closed access. Banners say what is
// going on; suspended and closed cabinets are view-only (a write is refused with a clear message and
// changes nothing), the others work as before.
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

type Status = 'trial' | 'past_due' | 'suspended' | 'closed';
const orgs = new Map<Status, SecondOrg & { suffix: string }>();

test.beforeAll(async () => {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    let oblast = 11;
    for (const status of ['trial', 'past_due', 'suspended', 'closed'] as const) {
      const suffix = `_acc${status.replace('_', '')}${RUN}`;
      const org = await createSecondOrg((oblast += 1) % 20, suffix);
      const endsInDays = status === 'trial' ? 5 : -3;
      await db.entitlement.create({
        data: {
          organizationId: org.id,
          productCode: 'medical',
          limits: { screens: 5, branches: 5, users: 5 },
          startsAt: new Date(Date.now() - 60 * DAY),
          endsAt: new Date(Date.now() + endsInDays * DAY),
          status,
          createdBy: 'system',
        },
      });
      orgs.set(status, { ...org, suffix });
    }
  } finally {
    await db.$disconnect();
  }
});
test.afterAll(async () => {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    for (const org of orgs.values()) {
      await db.entitlement.deleteMany({ where: { organizationId: org.id } });
      await org.remove();
    }
  } finally {
    await db.$disconnect();
  }
});

async function open(page: Page, status: Status) {
  const org = orgs.get(status)!;
  await page.goto(cabinetUrl());
  await page.getByLabel('Логін').fill(`${ORG2_LOGIN}${org.suffix}`);
  await page.getByLabel('Пароль').fill(ORG2_PASSWORD);
  await loginGate();
  await page.getByLabel('Пароль').press('Enter');
  await expect(page.getByRole('navigation', { name: 'Розділи' })).toBeVisible();
  return org;
}

const banner = (page: Page) => page.getByRole('region', { name: 'Статус доступу' });
const floorCount = async (organizationId: string) => {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    return await db.floor.count({ where: { organizationId } });
  } finally {
    await db.$disconnect();
  }
};

async function tryAddFloor(page: Page, number: string) {
  await page.goto(`${cabinetUrl()}#/floors`);
  await page.getByRole('button', { name: 'Додати поверх' }).click();
  await page.getByLabel('Номер поверху').fill(number);
  await page.getByRole('button', { name: 'Зберегти' }).click();
}

test('trial: days left, the cabinet works', async ({ page }) => {
  await open(page, 'trial');
  await expect(banner(page)).toContainText('Пробний період: залишилось');
  await page.screenshot({ path: path.join(shots, 'access-trial.png') });
});

test('past due: the grace banner, writing still works', async ({ page }) => {
  const org = await open(page, 'past_due');
  await expect(banner(page)).toContainText('Строк доступу закінчився');
  await expect(banner(page)).toContainText('буде лише для перегляду');
  await tryAddFloor(page, '7');
  await expect.poll(() => floorCount(org.id)).toBe(2);
  await page.screenshot({ path: path.join(shots, 'access-past-due.png') });
});

for (const [status, text] of [
  ['suspended', 'Доступ призупинено: кабінет лише для перегляду'],
  ['closed', 'Доступ закрито: кабінет лише для перегляду та експорту даних'],
] as const) {
  test(`${status}: view-only, a write is refused and changes nothing`, async ({ page }) => {
    const org = await open(page, status);
    await expect(banner(page)).toContainText(text);
    const before = await floorCount(org.id);
    await tryAddFloor(page, '8');
    await expect(page.getByRole('alert')).toContainText('Кабінет лише для перегляду');
    expect(await floorCount(org.id)).toBe(before);
    // Reading still works.
    await page.goto(`${cabinetUrl()}#/floors`);
    await expect(page.getByRole('table', { name: 'Поверхи закладу' })).toBeVisible();
    const axe = await new AxeBuilder({ page }).include('[aria-label="Статус доступу"]').analyze();
    expect(axe.violations).toEqual([]);
    await page.screenshot({ path: path.join(shots, `access-${status}.png`) });
  });
}

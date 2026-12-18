// Deleting a client (commit 5d5004c): owner only, only after every access is closed, with the typed
// name and a step-up code; the client leaves the list. A manager sees no button, an open access
// blocks it in the UI and the server refuses it when the UI is bypassed.
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { createSecondOrg, type SecondOrg } from './support/second-org.js';
import { createStaff, openClient, signInToClients } from './support/platform-session.js';
import { nextCode, STEP_UP_TITLE, stepUpViaApi } from './support/step-up.js';

const root = path.resolve(import.meta.dirname, '..');
const OWNER = 'delete-owner@platform.example';
const MANAGER = 'delete-manager@platform.example';
// Platform journal rows cannot be deleted, so these organizations stay: a fresh id each run.
const RUN = Date.now().toString(36);
const DAY = 86_400_000;
const CLOSED_NAME = `Закритий клієнт для видалення ${RUN}`;
const ACTIVE_NAME = `Активний клієнт без видалення ${RUN}`;

let closed: SecondOrg;
let active: SecondOrg;
let ownerSecret: string;
let managerSecret: string;

async function grant(orgId: string, status: 'closed' | 'active') {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    await db.entitlement.create({
      data: {
        organizationId: orgId,
        productCode: 'medical',
        limits: { screens: 5, branches: 5, users: 5 },
        startsAt: new Date(Date.now() - 60 * DAY),
        endsAt: new Date(Date.now() + (status === 'closed' ? -3 : 30) * DAY),
        status,
        createdBy: 'system',
      },
    });
  } finally {
    await db.$disconnect();
  }
}

test.beforeAll(async () => {
  closed = await createSecondOrg(8, `_delc${RUN}`);
  active = await createSecondOrg(9, `_dela${RUN}`);
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    await db.organization.update({ where: { id: closed.id }, data: { name: CLOSED_NAME } });
    await db.organization.update({ where: { id: active.id }, data: { name: ACTIVE_NAME } });
  } finally {
    await db.$disconnect();
  }
  await grant(closed.id, 'closed');
  await grant(active.id, 'active');
  ownerSecret = createStaff(OWNER, 'owner');
  managerSecret = createStaff(MANAGER, 'manager');
});

test('a manager does not get the delete button', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signInToClients(page, MANAGER, managerSecret);
  await openClient(page, CLOSED_NAME);
  await expect(page.getByRole('button', { name: 'Змінити ліміти' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Видалити клієнта' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Видалення клієнта' })).toHaveCount(0);
});

test('owner: an open access blocks deletion, a closed client is deleted with name and code', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signInToClients(page, OWNER, ownerSecret);

  // Active client: the button is disabled and says why.
  await openClient(page, ACTIVE_NAME);
  const blocked = page.getByRole('button', { name: 'Видалити клієнта' });
  await expect(blocked).toBeDisabled();
  await expect(page.getByText('Спершу закрийте доступ')).toBeVisible();

  // The UI bypassed: the server refuses, and the client is still in the database.
  await stepUpViaApi(page, ownerSecret);
  const refused = await page.evaluate(
    async ({ id, name }) => {
      const res = await fetch(`/api/platform/clients/${id}/delete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirmName: name, reason: 'обхід інтерфейсу' }),
      });
      return res.status;
    },
    { id: active.id, name: ACTIVE_NAME },
  );
  expect(refused).toBe(409);
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    expect((await db.organization.findUniqueOrThrow({ where: { id: active.id } })).deletedAt).toBe(
      null,
    );
  } finally {
    await db.$disconnect();
  }

  // Closed client: the dialog, a wrong name stops it in the browser.
  await page.getByRole('link', { name: '← До списку клієнтів' }).click();
  await openClient(page, CLOSED_NAME);
  const button = page.getByRole('button', { name: 'Видалити клієнта' });
  await expect(button).toBeEnabled();
  await button.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Видалити клієнта' });
  await expect(dialog).toContainText('відновити може лише розробник');
  await dialog.getByLabel('Причина').fill('Договір розірвано');
  await dialog.getByLabel(/введіть назву клієнта/).fill('Інша назва');
  await dialog.getByRole('button', { name: 'Так, видалити' }).click();
  await expect(dialog.getByLabel(/введіть назву клієнта/)).toHaveAttribute('aria-invalid', 'true');
  await page.screenshot({
    path: path.join(root, 'docs/screenshots/superadmin-delete-client-e2e.png'),
  });

  // The right name: the step-up code was spent through the API above, so no second dialog is needed
  // while the confirmation is fresh; if the server asks anyway, the code is typed.
  await dialog.getByLabel(/введіть назву клієнта/).fill(CLOSED_NAME);
  await dialog.getByRole('button', { name: 'Так, видалити' }).click();
  const stepUp = page.getByRole('dialog', { name: STEP_UP_TITLE });
  if (await stepUp.isVisible().catch(() => false)) {
    await stepUp.getByLabel('Код із застосунку').fill(nextCode(ownerSecret, 2));
    await page.keyboard.press('Enter');
  }

  // Back on the list with a message; the client is gone from the list and the search.
  await expect(page.getByText(`Клієнта «${CLOSED_NAME}» видалено`)).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Клієнти' })).toBeVisible();
  await page.getByLabel('Пошук: назва або ЄДРПОУ').fill(RUN);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('link', { name: ACTIVE_NAME, exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: CLOSED_NAME, exact: true })).toHaveCount(0);
  await page.screenshot({
    path: path.join(root, 'docs/screenshots/superadmin-delete-client-list.png'),
  });

  // Soft delete: the row stays with a mark.
  const dbAfter = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    expect(
      (await dbAfter.organization.findUniqueOrThrow({ where: { id: closed.id } })).deletedAt,
    ).not.toBe(null);
  } finally {
    await dbAfter.$disconnect();
  }
});

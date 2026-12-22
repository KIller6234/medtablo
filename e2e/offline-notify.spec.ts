// КК-5 (ADR 0046): the administrator switches the letters about offline screens on in the cabinet; the
// server job then claims the letter of a screen that went quiet (the claim row carries the delivery:
// the dev stack mails through the console transport, which cannot be read from here, so the text of
// the letters is covered by apps/server/src/jobs/offline-notices.test.ts) and later the "back" letter.
//
// Run: LD_LIBRARY_PATH=$HOME/pwlibs/root/usr/lib/x86_64-linux-gnu npx playwright test --project=chromium e2e/offline-notify.spec.ts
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
const SUFFIX = '_offnotify';
let org: SecondOrg;

const withDb = async <T>(work: (db: ReturnType<typeof createPrisma>) => Promise<T>): Promise<T> => {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    return await work(db);
  } finally {
    await db.$disconnect();
  }
};

test.beforeAll(async () => {
  org = await createSecondOrg(4, SUFFIX);
  await withDb((db) =>
    db.user.updateMany({
      where: { organizationId: org.id },
      data: { email: 'offnotify-e2e@example.org', emailVerifiedAt: new Date() },
    }),
  );
});
test.afterAll(async () => {
  await withDb(async (db) => {
    await db.screenOfflineNotice.deleteMany({ where: { organizationId: org.id } });
    await db.offlineNotifySettings.deleteMany({ where: { organizationId: org.id } });
  });
  await org.remove();
});

test('switch on, save, and the job tells about a quiet screen and its return', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await loginGate();
  await page.goto(process.env.E2E_CABINET_URL!);
  await page.getByLabel('Логін').fill(`${ORG2_LOGIN}${SUFFIX}`);
  await page.getByLabel('Пароль').fill(ORG2_PASSWORD);
  await page.getByRole('button', { name: 'Увійти' }).click();
  await page.getByRole('link', { name: 'Сповіщення' }).click();

  await expect(page.getByLabel(/Надсилати листи/)).not.toBeChecked();
  await expect(page.getByLabel(/Скільки хвилин/)).toHaveValue('30');
  await expect(page.getByText(/Telegram/)).toBeVisible();

  // A threshold out of range is refused before any request.
  await page.getByLabel(/Скільки хвилин/).fill('5');
  await page.getByRole('button', { name: 'Зберегти' }).click();
  await expect(page.getByRole('alert')).toContainText('від 15 до 240');

  await page.getByLabel(/Надсилати листи/).check();
  await page.getByLabel(/Скільки хвилин/).fill('15');
  await page.getByLabel(/Адмін 2/).check();
  await page.getByRole('button', { name: 'Зберегти' }).click();
  await expect(page.getByText('Збережено.')).toBeVisible();
  await page.screenshot({ path: path.join(shots, 'offline-notify-cabinet.png'), fullPage: true });
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual(
    [],
  );

  await page.reload();
  await page.getByRole('link', { name: 'Сповіщення' }).click();
  await expect(page.getByLabel(/Надсилати листи/)).toBeChecked();
  await expect(page.getByLabel(/Скільки хвилин/)).toHaveValue('15');
  await expect(page.getByLabel(/Адмін 2/)).toBeChecked();

  // A paired screen that was seen 45 minutes ago, and one that was never seen.
  const screenId = await withDb(async (db) => {
    await db.screen.create({
      data: { organizationId: org.id, name: 'Ніколи (e2e)', tokenHash: `never-${Date.now()}` },
    });
    return (
      await db.screen.create({
        data: {
          organizationId: org.id,
          name: 'Вхід (e2e)',
          tokenHash: `quiet-${Date.now()}`,
          lastSeenAt: new Date(Date.now() - 45 * 60_000),
        },
      })
    ).id;
  });
  const notice = () => withDb((db) => db.screenOfflineNotice.findFirst({ where: { screenId } }));

  // The job runs every minute (the first run 20 s after the start).
  await expect
    .poll(async () => (await notice())?.offlineSentAt ?? null, { timeout: 100_000 })
    .not.toBeNull();
  const first = (await notice())!;
  expect(first.failures).toBe(0);
  expect(
    await withDb((db) => db.screenOfflineNotice.count({ where: { organizationId: org.id } })),
  ).toBe(1);

  // The screen comes back: the second, short letter.
  await withDb((db) =>
    db.screen.update({ where: { id: screenId }, data: { lastSeenAt: new Date() } }),
  );
  await expect
    .poll(async () => (await notice())?.recoverySentAt ?? null, { timeout: 100_000 })
    .not.toBeNull();
  expect((await notice())!.offlineSentAt?.getTime()).toBe(first.offlineSentAt?.getTime());
});

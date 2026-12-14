// СА-13: the owner downloads the journal as CSV with the filters that are on screen; text typed by
// a clinic that looks like a formula arrives as text; the export itself is in the journal.
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { base32Decode, totpCode, totpStep } from '../apps/server/src/platform/totp.js';
import { PLATFORM_KEY_SECRET } from './support/stack.js';
import { loginGate } from './support/login-gate.js';

const root = path.resolve(import.meta.dirname, '..');
const PASSWORD = 'e2e-platform-password';
const RUN = Date.now().toString(36);
const ORG = `org_e2e_jexport_${RUN}`;
const CLIENT = `Експортна клініка ${RUN}`;
const EMAIL = `jexport-owner-${RUN}@platform.example`;
const FORMULA = '=HYPERLINK("http://evil.example","натисніть")';

function createOwner(): string {
  const out = execFileSync(
    process.execPath,
    ['--import', 'tsx', 'apps/server/src/platform-user-cli.ts', EMAIL, 'Оператор', 'owner'],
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

async function seed(): Promise<void> {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    await db.organization.create({ data: { id: ORG, name: CLIENT, region: 10 } });
    await db.auditLog.createMany({
      data: [
        { reason: FORMULA, action: 'product.update' },
        { reason: 'Звичайна причина, з комою', action: 'product.update' },
      ].map((r) => ({
        ...r,
        actorType: 'platform' as const,
        actor: EMAIL,
        organizationId: ORG,
        before: { status: 'draft' },
        after: { status: 'on_sale' },
      })),
    });
  } finally {
    await db.$disconnect();
  }
}

async function signIn(page: Page, secret: string): Promise<void> {
  await page.goto(process.env.E2E_PLATFORM_URL!);
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Пароль').fill(PASSWORD);
  await page
    .getByLabel('Код із застосунку')
    .fill(totpCode(base32Decode(secret), totpStep(Date.now())));
  await loginGate();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Огляд' })).toBeFocused();
  await page.getByRole('navigation').getByRole('link', { name: 'Клієнти' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Клієнти' })).toBeFocused();
}

test('journal export to CSV', async ({ page }) => {
  const secret = createOwner();
  await seed();
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, secret);

  await page.getByRole('navigation').getByRole('link', { name: 'Журнал' }).press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Журнал' })).toBeFocused();
  await page.getByRole('combobox', { name: 'Клієнт' }).selectOption({ label: CLIENT });
  await page.getByRole('button', { name: 'Знайти' }).press('Enter');
  await expect(page).toHaveURL(/client=/);
  await expect(page.getByRole('row').filter({ hasText: 'Звичайна причина' })).toBeVisible();

  const button = page.getByRole('button', { name: 'Експорт CSV' });
  await button.focus();
  const download = page.waitForEvent('download');
  await page.keyboard.press('Enter');
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^journal-\d{4}-\d{2}-\d{2}\.csv$/);
  await expect(page.getByText('Файл завантажено.')).toBeVisible();
  await expect(button).toBeFocused();

  const text = await readFile((await file.path())!, 'utf8');
  expect(text.startsWith('﻿"Коли (UTC)"')).toBe(true);
  const lines = text.split('\r\n').filter(Boolean);
  expect(lines).toHaveLength(3);
  expect(text).toContain(`"'=HYPERLINK(""http://evil.example"",""натисніть"")"`);
  expect(text).toContain('"Звичайна причина, з комою"');
  expect(text).toContain(CLIENT);
  expect(text).not.toMatch(/(^|,)"=/m);

  expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);
  await page.screenshot({
    path: path.join(root, 'docs/screenshots/superadmin-journal-export.png'),
    fullPage: true,
  });

  // The export is itself journalled (the filter list is read again on reload).
  await page.reload();
  await page.getByRole('combobox', { name: 'Дія' }).selectOption('journal.export');
  await page.getByLabel('По дату').fill('');
  await page.getByRole('combobox', { name: 'Клієнт' }).selectOption('');
  await page.getByRole('button', { name: 'Знайти' }).click();
  await expect(
    page
      .getByRole('row')
      .filter({ hasText: 'Експорт журналу в CSV' })
      .filter({ hasText: EMAIL })
      .first(),
  ).toBeVisible();
});

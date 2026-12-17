// А1 / СА-14: «Увійти в кабінет». The platform owner opens a client's cabinet in a new tab as its
// owner (red support bar, forbidden actions, "Вийти"), the ticket works once, a manager without the
// right sees no button, a client without an owner is refused; both journals tell the story.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import argon2 from 'argon2';
import { expect, test, type Page } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { base32Decode, totpCode, totpStep } from '../apps/server/src/platform/totp.js';
import { createSecondOrg, type SecondOrg } from './support/second-org.js';
import { PLATFORM_KEY_SECRET } from './support/stack.js';
import { loginGate } from './support/login-gate.js';
import { nextCode, STEP_UP_TITLE, stepUpViaApi } from './support/step-up.js';

const root = path.resolve(import.meta.dirname, '..');
const PASSWORD = 'e2e-platform-password';
const OWNER_EMAIL = 'imp-owner@platform.example';
const OWNER2_EMAIL = 'imp-owner2@platform.example';
const OWNER3_EMAIL = 'imp-owner3@platform.example';
const MANAGER_EMAIL = 'imp-manager@platform.example';
const REASON = 'Допомога з розкладом, заявка № 42';
const LONG_NAME =
  'Комунальне некомерційне підприємство «Міська клінічна лікарня № 3» Деснянського району міста Києва';
const adminUrl = () => process.env.E2E_ADMIN_URL!;
const superUrl = () => process.env.E2E_SUPERADMIN_URL!;
const platformUrl = () => process.env.E2E_PLATFORM_URL!;

function createStaff(email: string, role: 'owner' | 'manager'): string {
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

async function signIn(page: Page, email: string, secret: string): Promise<void> {
  await page.goto(platformUrl());
  await page.getByLabel('Email').fill(email);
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

// Platform journal rows cannot be deleted, so an organization of an earlier run stays: a fresh id each run.
const RUN = Date.now().toString(36);

let withOwner: SecondOrg;
let noOwner: SecondOrg;
let ownerSecret: string;
let managerSecret: string;
let owner2Secret: string;
let owner3Secret: string;

test.beforeAll(async () => {
  withOwner = await createSecondOrg(6, `_sup${RUN}`);
  noOwner = await createSecondOrg(7, `_noown${RUN}`);
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    await db.organization.update({ where: { id: withOwner.id }, data: { name: LONG_NAME } });
    await db.user.updateMany({
      where: { organizationId: withOwner.id },
      data: { role: 'owner', login: 'clinic-owner-sup' },
    });
    // A second user the owner could normally promote or reset: the support session may not.
    await db.user.create({
      data: {
        organizationId: withOwner.id,
        login: 'clinic-admin-sup',
        name: 'Другий адмін',
        role: 'admin',
        passwordHash: await argon2.hash('e2e-Sup-Password-12345', { type: argon2.argon2id }),
      },
    });
    await db.organization.update({
      where: { id: noOwner.id },
      data: { name: 'Заклад без власника (e2e)' },
    });
  } finally {
    await db.$disconnect();
  }
  ownerSecret = createStaff(OWNER_EMAIL, 'owner');
  managerSecret = createStaff(MANAGER_EMAIL, 'manager');
  owner2Secret = createStaff(OWNER2_EMAIL, 'owner');
  owner3Secret = createStaff(OWNER3_EMAIL, 'owner');
});

test('owner signs in as the client: bar, restrictions, exit, one-time ticket, journals', async ({
  page,
  context,
  browser,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, OWNER_EMAIL, ownerSecret);

  // The client card by keyboard: the dialog opens, Esc closes it, the focus returns to the button.
  await page.getByLabel('Пошук: назва або ЄДРПОУ').fill('Деснянського');
  await page.keyboard.press('Enter');
  await page.getByRole('link', { name: LONG_NAME }).press('Enter');
  await expect(page.getByRole('heading', { level: 2, name: LONG_NAME })).toBeFocused();
  const enter = page.getByRole('button', { name: 'Увійти в кабінет' });
  await enter.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Увійти в кабінет клієнта' });
  await expect(dialog.getByLabel('Причина')).toBeFocused();
  await page.screenshot({ path: path.join(root, 'docs/screenshots/superadmin-impersonation.png') });
  expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(enter).toBeFocused();

  // An empty reason is refused before anything is sent.
  await page.keyboard.press('Enter');
  await dialog.getByRole('button', { name: 'Увійти в кабінет' }).click();
  await expect(dialog.getByText('Вкажіть причину')).toBeVisible();

  await dialog.getByLabel('Причина').fill(REASON);
  const issued = page.waitForResponse(
    (r) =>
      r.url().endsWith('/impersonate') && r.request().method() === 'POST' && r.status() === 200,
  );
  const popupEvent = page.waitForEvent('popup');
  await dialog.getByLabel('Причина').press('Tab'); // to the cancel/submit buttons, by keyboard
  await dialog.getByRole('button', { name: 'Увійти в кабінет' }).focus();
  await page.keyboard.press('Enter');
  // ADR 0038: a ticket for a cabinet needs a fresh code; the reason typed above is kept.
  const stepUp = page.getByRole('dialog', { name: STEP_UP_TITLE });
  await expect(stepUp.getByLabel('Код із застосунку')).toBeFocused();
  await stepUp.getByLabel('Код із застосунку').fill(nextCode(ownerSecret));
  await page.keyboard.press('Enter');
  const issuedUrl = ((await (await issued).json()) as { url: string }).url;
  const cabinetOrigin = new URL(adminUrl()).origin;
  // The server names the cabinet itself (CABINET_ORIGIN): the link works from the superadmin's host.
  expect(issuedUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/organization\/impersonate#ticket=[\w-]+$/);
  expect(new URL(issuedUrl).origin).toBe(cabinetOrigin);
  expect(new URL(issuedUrl).origin).not.toBe(new URL(superUrl()).origin);
  const ticketPath = issuedUrl.slice(cabinetOrigin.length);
  const popup = await popupEvent;
  await popup.waitForURL((u) => u.origin === cabinetOrigin);

  // The cabinet: a red bar, the right words, the ticket is gone from the address.
  const bar = popup.getByRole('status').filter({ hasText: 'Режим підтримки' });
  await expect(bar).toContainText(`Режим підтримки — ви в кабінеті ${LONG_NAME} як ${OWNER_EMAIL}`);
  await expect(bar).toContainText(/Залишилось: (29|30) хв/);
  expect(popup.url()).not.toContain('ticket=');
  const end = popup.getByRole('button', { name: 'Вийти з режиму підтримки' });
  await expect(end).toBeVisible();
  const barBox = bar.locator('xpath=..');
  await expect(barBox).toHaveCSS('background-color', 'rgb(143, 28, 18)');
  await popup.setViewportSize({ width: 1280, height: 800 });
  await popup.screenshot({ path: path.join(root, 'docs/screenshots/clinic-support-banner.png') });
  expect((await new AxeBuilder({ page: popup }).analyze()).violations.map((v) => v.id)).toEqual([]);

  // Narrow screen: the long name wraps inside the bar, nothing scrolls sideways, "Вийти" is visible.
  await popup.setViewportSize({ width: 375, height: 700 });
  await expect(end).toBeInViewport();
  expect(
    await popup.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
  await popup.screenshot({
    path: path.join(root, 'docs/screenshots/clinic-support-banner-narrow.png'),
  });
  await popup.setViewportSize({ width: 1280, height: 800 });

  // Restricted actions are off in the UI...
  await popup.goto(`${cabinetOrigin}/#/users`);
  await expect(popup.getByText('У режимі підтримки зміни користувачів недоступні.')).toBeVisible();
  const transfer = popup.getByRole('button', { name: 'Передати власність: clinic-admin-sup' });
  await expect(transfer).toBeDisabled();
  await expect(popup.getByRole('button', { name: /Задати пароль/ }).first()).toBeDisabled();
  await expect(popup.getByRole('button', { name: 'Додати користувача' })).toBeDisabled();
  await expect(popup.getByRole('button', { name: 'Змінити пароль' })).toBeDisabled();

  // ...and refused by the server even when the UI is bypassed.
  const refused = await popup.evaluate(async () => {
    const list = (await (await fetch('/api/users')).json()) as {
      items?: { id: string; login: string }[];
    };
    const users = list.items ?? (list as unknown as { id: string; login: string }[]);
    const target = users.find((u) => u.login === 'clinic-admin-sup')!;
    const res = await fetch(`/api/users/${target.id}/transfer-ownership`, { method: 'POST' });
    const pw = await fetch(`/api/users/${target.id}/password`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'e2e-New-Password-12345' }),
    });
    return { transfer: res.status, password: pw.status, body: await pw.text() };
  });
  expect(refused.transfer).toBe(403);
  expect(refused.password).toBe(403);
  expect(refused.body).toContain('impersonation_forbidden');

  // An allowed change is made on the client's behalf (an appearance/organization tweak via API).
  const allowed = await popup.evaluate(async () => {
    const res = await fetch('/api/settings/lang-rotation', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ langs: ['uk'], seconds: 20 }),
    });
    return res.status;
  });
  expect(allowed).toBe(200);

  // The client's own journal: «Підтримка платформи», no e-mail and no address.
  await popup.goto(`${cabinetOrigin}/#/audit`);
  const rows = popup.getByRole('row').filter({ hasText: 'Підтримка платформи' });
  await expect(rows.first()).toBeVisible();
  const journalText = await popup.getByRole('table').innerText();
  expect(journalText).not.toContain(OWNER_EMAIL);
  expect(journalText).not.toMatch(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
  expect(journalText).not.toContain('127.0.0.1');
  await popup.screenshot({
    path: path.join(root, 'docs/screenshots/clinic-support-journal.png'),
    fullPage: true,
  });
  const apiAudit = await popup.evaluate(async () => (await fetch('/api/audit')).text());
  expect(apiAudit).not.toContain('imp-owner');
  expect(apiAudit).not.toContain('127.0.0.1');
  expect(apiAudit).not.toContain('"impersonatedBy"');

  // "Вийти": by keyboard; the session is over and the cabinet asks for a login.
  await end.focus();
  await popup.keyboard.press('Enter');
  await expect(popup.getByRole('heading', { name: 'Вхід до адмін-панелі' })).toBeVisible();
  await expect(popup.getByRole('button', { name: 'Вийти з режиму підтримки' })).toHaveCount(0);
  const afterExit = await popup.evaluate(async () => (await fetch('/api/auth/me')).status);
  expect(afterExit).toBe(401);

  // The ticket was spent: a second visit says so and offers the sign-in page.
  const second = await context.newPage();
  await second.goto(`${cabinetOrigin}${ticketPath}`);
  await expect(
    second.getByRole('heading', { name: 'Посилання недійсне або застаріло' }),
  ).toBeVisible();
  await expect(second.getByRole('link', { name: 'Перейти до сторінки входу' })).toBeVisible();
  expect(second.url()).not.toContain('ticket=');
  expect(await second.evaluate(async () => (await fetch('/api/auth/me')).status)).toBe(401);
  // Another browser, the same ticket: the same answer.
  const other = await browser.newContext({ locale: 'uk-UA' });
  try {
    const p = await other.newPage();
    await p.goto(`${cabinetOrigin}${ticketPath}`);
    await expect(
      p.getByRole('heading', { name: 'Посилання недійсне або застаріло' }),
    ).toBeVisible();
  } finally {
    await other.close();
  }
  // A made-up ticket.
  // A hash-only change would not reload the page: leave it first.
  await second.goto('about:blank');
  await second.goto(`${cabinetOrigin}/organization/impersonate#ticket=${'A'.repeat(43)}`);
  await expect(
    second.getByRole('heading', { name: 'Посилання недійсне або застаріло' }),
  ).toBeVisible();
  await second.goto(`${cabinetOrigin}/organization/impersonate`);
  await expect(
    second.getByRole('heading', { name: 'Посилання недійсне або застаріло' }),
  ).toBeVisible();
  await second.close();

  // The platform journal: start and end of the session, with the client.
  await page.getByRole('navigation').getByRole('link', { name: 'Журнал' }).press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Журнал' })).toBeFocused();
  const journal = page.getByRole('table');
  await expect(journal).toContainText('Початок сеансу підтримки');
  await expect(journal).toContainText('Кінець сеансу підтримки');
  await expect(journal).toContainText('Створено посилання для входу в кабінет');
  await expect(journal).toContainText(REASON);
  await expect(journal).toContainText(OWNER_EMAIL);
  await page.screenshot({
    path: path.join(root, 'docs/screenshots/superadmin-impersonation-journal.png'),
    fullPage: true,
  });
});

test('a manager without the right sees no button; a client without an owner is refused', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, MANAGER_EMAIL, managerSecret);
  await page.getByLabel('Пошук: назва або ЄДРПОУ').fill('Деснянського');
  await page.keyboard.press('Enter');
  await page.getByRole('link', { name: LONG_NAME }).click();
  await expect(page.getByRole('heading', { level: 2, name: LONG_NAME })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Увійти в кабінет' })).toHaveCount(0);
  // Bypassing the UI: the server says no (and issues no ticket).
  const denied = await page.evaluate(async (id) => {
    const res = await fetch(`/api/platform/clients/${id}/impersonate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'Спроба без права' }),
    });
    return { status: res.status, body: await res.text() };
  }, withOwner.id);
  expect(denied.status).toBe(403);
  expect(denied.body).toContain('impersonation_not_allowed');
  expect(denied.body).not.toContain('ticket=');
  await page.context().clearCookies();

  // The owner of the platform, a client with no owner.
  await signIn(page, OWNER2_EMAIL, owner2Secret);
  await page.getByLabel('Пошук: назва або ЄДРПОУ').fill('без власника');
  await page.keyboard.press('Enter');
  await page.getByRole('link', { name: 'Заклад без власника (e2e)' }).click();
  await page.getByRole('button', { name: 'Увійти в кабінет' }).click();
  const dialog = page.getByRole('dialog', { name: 'Увійти в кабінет клієнта' });
  await dialog.getByLabel('Причина').fill('Перевірка без власника');
  await dialog.getByRole('button', { name: 'Увійти в кабінет' }).click();
  const stepUp = page.getByRole('dialog', { name: STEP_UP_TITLE });
  await stepUp.getByLabel('Код із застосунку').fill(nextCode(owner2Secret));
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('alert')).toContainText(
    'У клієнта немає власника кабінету. Призначте власника в картці клієнта й повторіть.',
  );
  await page.screenshot({
    path: path.join(root, 'docs/screenshots/superadmin-impersonation-no-owner.png'),
  });
});

test('an expired ticket and an expired support session both end at the sign-in', async ({
  page,
  context,
}) => {
  await signIn(page, OWNER3_EMAIL, owner3Secret);
  await stepUpViaApi(page, owner3Secret);
  const issue = () =>
    page.evaluate(async (id) => {
      const res = await fetch(`/api/platform/clients/${id}/impersonate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reason: 'Перевірка строків' }),
      });
      const { url } = (await res.json()) as { url: string };
      return url.slice(url.indexOf('/organization/'));
    }, withOwner.id);
  const cabinet = new URL(adminUrl()).origin;
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    // A ticket older than its minute is refused although nobody used it.
    const stale = await issue();
    await db.impersonationTicket.updateMany({
      where: { organizationId: withOwner.id, usedAt: null },
      data: {
        createdAt: new Date(Date.now() - 120_000),
        expiresAt: new Date(Date.now() - 60_000),
      },
    });
    const late = await context.newPage();
    await late.goto(`${cabinet}${stale}`);
    await expect(
      late.getByRole('heading', { name: 'Посилання недійсне або застаріло' }),
    ).toBeVisible();

    // A session past its 30 minutes: the next load is the sign-in page, the bar is gone.
    // The same path with another fragment is not a navigation: leave the page first.
    await late.goto('about:blank');
    await late.goto(`${cabinet}${await issue()}`);
    await expect(late.getByRole('button', { name: 'Вийти з режиму підтримки' })).toBeVisible();
    await db.session.updateMany({
      where: { organizationId: withOwner.id, impersonatedBy: { not: null } },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await late.reload();
    await expect(late.getByRole('heading', { name: 'Вхід до адмін-панелі' })).toBeVisible();
    await expect(late.getByRole('button', { name: 'Вийти з режиму підтримки' })).toHaveCount(0);
  } finally {
    await db.$disconnect();
  }
});

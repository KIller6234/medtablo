// P1.17 (ADR 0022): the platform invites the first owner by e-mail, the owner invites an editor, the
// links work once, a revoked one is refused. In the dev stack no mail is sent: the dialogs show the
// link of the mail (test mode), which is how the spec follows it.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { base32Decode, totpCode, totpStep } from '../apps/server/src/platform/totp.js';
import { loginGate } from './support/login-gate.js';
import { createSecondOrg, type SecondOrg } from './support/second-org.js';
import { PLATFORM_KEY_SECRET } from './support/stack.js';
import { nextCode, STEP_UP_TITLE } from './support/step-up.js';

const root = path.resolve(import.meta.dirname, '..');
const shot = (name: string) => path.join(root, 'docs/screenshots', name);
// Platform journal rows cannot be deleted, so an organization of an earlier run stays: a fresh id each run.
const RUN = Date.now().toString(36);
const PLATFORM_PASSWORD = 'e2e-platform-password';
const STAFF = `inv-owner-${RUN}@platform.example`;
const NAME = `Клініка запрошень ${RUN}`;
const OWNER_LOGIN = `inv-boss-${RUN}`;
const EDITOR_LOGIN = `inv-editor-${RUN}`;
const PASSWORD = 'e2e-Invite-Password-12345';
const cabinetUrl = () => process.env.E2E_CABINET_URL!;
const platformUrl = () => process.env.E2E_PLATFORM_URL!;
const linkIn = (text: string) => /https?:\/\/\S*token=[\w-]+/.exec(text)?.[0] ?? '';

let org: SecondOrg;
let secret: string;

function createStaff(email: string): string {
  const out = execFileSync(
    process.execPath,
    ['--import', 'tsx', 'apps/server/src/platform-user-cli.ts', email, 'Оператор', 'owner'],
    {
      cwd: root,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        DATABASE_URL: process.env.E2E_DATABASE_URL,
        PLATFORM_KEY_SECRET,
        PLATFORM_USER_PASSWORD: PLATFORM_PASSWORD,
      },
    },
  );
  const found = /Secret: ([A-Z2-7]+)/.exec(out)?.[1];
  if (!found) throw new Error('the command printed no secret');
  return found;
}

test.beforeAll(async () => {
  org = await createSecondOrg(8, `_inv${RUN}`);
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    // A client of the platform that has nobody yet: exactly the case the invitation solves.
    await db.user.deleteMany({ where: { organizationId: org.id } });
    await db.organization.update({ where: { id: org.id }, data: { name: NAME } });
  } finally {
    await db.$disconnect();
  }
  secret = createStaff(STAFF);
});

async function acceptOn(page: Page, link: string, login: string, name: string) {
  await page.goto(link);
  // The token leaves the address bar at once.
  await expect(
    page.getByRole('heading', { level: 1, name: 'Запрошення до МедТабло' }),
  ).toBeVisible();
  expect(page.url()).not.toContain('token=');
  await page.getByLabel('Логін', { exact: true }).fill(login);
  await page.getByLabel('Ім’я (необов’язково)').fill(name);
  await page.getByLabel('Пароль', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Пароль ще раз').fill(PASSWORD);
}

test('platform invites the owner, the owner invites an editor, links work once', async ({
  page,
  browser,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });

  // 1. The superadmin: «Запросити власника» in the client card.
  await page.goto(platformUrl());
  await page.getByLabel('Email').fill(STAFF);
  await page.getByLabel('Пароль').fill(PLATFORM_PASSWORD);
  await page
    .getByLabel('Код із застосунку')
    .fill(totpCode(base32Decode(secret), totpStep(Date.now())));
  await loginGate();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Огляд' })).toBeFocused();
  await page.getByRole('navigation').getByRole('link', { name: 'Клієнти' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Клієнти' })).toBeFocused();
  await page.getByLabel('Пошук: назва або ЄДРПОУ').fill(NAME);
  await page.keyboard.press('Enter');
  await page.getByRole('link', { name: NAME }).press('Enter');
  await expect(page.getByRole('heading', { level: 2, name: NAME })).toBeFocused();

  const invite = page.getByRole('button', { name: 'Запросити власника' });
  await invite.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Запросити власника кабінету' });
  await expect(dialog.getByLabel('Пошта власника')).toBeFocused();
  await dialog.getByLabel('Пошта власника').fill('bad-address');
  await dialog.getByLabel('Причина').fill('Новий договір, заявка 17');
  await dialog.getByRole('button', { name: 'Надіслати запрошення' }).click();
  await expect(dialog.getByText('Введіть пошту у форматі name@example.org')).toBeVisible();
  await dialog.getByLabel('Пошта власника').fill(`boss-${RUN}@example.org`);
  await page.screenshot({ path: shot('superadmin-invite-owner.png') });
  expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);
  await dialog.getByRole('button', { name: 'Надіслати запрошення' }).click();
  // ADR 0038: an owner change asks for a fresh authenticator code (the code of the next time step).
  const stepUp = page.getByRole('dialog', { name: STEP_UP_TITLE });
  await stepUp.getByLabel('Код із застосунку').fill(nextCode(secret));
  await page.keyboard.press('Enter');
  const notice = page.getByRole('status').filter({ hasText: 'Тестовий режим' });
  await expect(notice).toBeVisible();
  const ownerLink = linkIn((await notice.textContent()) ?? '');
  expect(ownerLink).toContain('/organization/invite#token=');
  // The owner does not exist yet, but an invitation is already open: a second one is refused.
  await invite.click();
  await page.getByRole('dialog').getByLabel('Пошта власника').fill(`other-${RUN}@example.org`);
  await page.getByRole('dialog').getByLabel('Причина').fill('Повторно');
  await page.getByRole('dialog').getByRole('button', { name: 'Надіслати запрошення' }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('вже надіслано');
  await page.keyboard.press('Escape');

  // 2. The invited person sets the login and the password.
  const fresh = async () =>
    (
      await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'uk-UA' })
    ).newPage();
  const guest = await fresh();
  await acceptOn(guest, ownerLink, OWNER_LOGIN, 'Власниця Клініки');
  await guest.getByLabel('Пароль ще раз').fill('different-password-1');
  await guest.getByRole('button', { name: 'Створити обліковий запис' }).click();
  await expect(guest.getByRole('alert')).toHaveText('Паролі не збігаються');
  await guest.screenshot({ path: shot('admin-invite-accept.png') });
  expect((await new AxeBuilder({ page: guest }).analyze()).violations.map((v) => v.id)).toEqual([]);
  await guest.getByLabel('Пароль ще раз').fill(PASSWORD);
  await guest.getByRole('button', { name: 'Створити обліковий запис' }).click();
  await expect(guest.getByRole('status')).toHaveText(
    'Обліковий запис створено. Тепер можна увійти.',
  );
  await guest.screenshot({ path: shot('admin-invite-done.png') });

  // The link works once.
  await guest.goto(cabinetUrl()); // a mailed link always opens a fresh page
  await guest.goto(ownerLink);
  await guest.getByLabel('Логін', { exact: true }).fill(`${OWNER_LOGIN}-2`);
  await guest.getByLabel('Пароль', { exact: true }).fill(PASSWORD);
  await guest.getByLabel('Пароль ще раз').fill(PASSWORD);
  await guest.getByRole('button', { name: 'Створити обліковий запис' }).click();
  await expect(guest.getByRole('heading', { name: 'Запрошення недійсне' })).toBeVisible();

  // 3. The new owner signs in and invites an editor; the list shows the state.
  await loginGate();
  await guest.goto(cabinetUrl());
  await guest.getByLabel('Логін').fill(OWNER_LOGIN);
  await guest.getByLabel('Пароль').fill(PASSWORD);
  await guest.getByLabel('Пароль').press('Enter');
  await guest.getByRole('link', { name: 'Користувачі' }).click();
  await expect(guest.getByRole('heading', { name: 'Запрошення' })).toBeVisible();
  await guest.getByRole('button', { name: 'Запросити за поштою' }).click();
  const form = guest.getByRole('dialog', { name: 'Нове запрошення' });
  await form.getByLabel('Пошта').fill(`editor-${RUN}@example.org`);
  await form.getByLabel('Роль').selectOption('editor');
  await form.getByRole('button', { name: 'Запросити' }).click();
  const sent = guest.locator('p', { hasText: 'Тестовий режим: пошту не надіслано' });
  await expect(sent).toBeVisible();
  const editorLink = linkIn((await sent.textContent()) ?? '');
  await expect(guest.getByRole('table', { name: 'Запрошення до закладу' })).toContainText('Очікує');
  await guest.screenshot({ path: shot('admin-invitations-panel.png'), fullPage: true });
  expect((await new AxeBuilder({ page: guest }).analyze()).violations.map((v) => v.id)).toEqual([]);

  // A second invitation to be revoked.
  await guest.getByRole('button', { name: 'Запросити за поштою' }).click();
  await guest.getByRole('dialog').getByLabel('Пошта').fill(`later-${RUN}@example.org`);
  await guest.getByRole('dialog').getByRole('button', { name: 'Запросити' }).click();
  const revokedLink = linkIn(
    (await guest.locator('p', { hasText: 'Тестовий режим: пошту не надіслано' }).textContent()) ??
      '',
  );
  await guest.getByRole('button', { name: `Відкликати: later-${RUN}@example.org` }).click();
  await guest.getByRole('alertdialog').getByRole('button', { name: 'Відкликати' }).click();
  await expect(guest.getByRole('table', { name: 'Запрошення до закладу' })).toContainText(
    'Відкликано',
  );

  // 4. The editor accepts and signs in; the revoked link is refused.
  const editor = await fresh();
  await acceptOn(editor, editorLink, EDITOR_LOGIN, 'Редактор');
  await editor.getByRole('button', { name: 'Створити обліковий запис' }).click();
  await expect(editor.getByRole('status')).toContainText('Обліковий запис створено');
  await loginGate();
  await editor.goto(cabinetUrl());
  await editor.getByLabel('Логін').fill(EDITOR_LOGIN);
  await editor.getByLabel('Пароль').fill(PASSWORD);
  await editor.getByLabel('Пароль').press('Enter');
  await expect(editor.getByRole('link', { name: 'Розклад' })).toBeVisible();
  // An editor has no «Користувачі» tab.
  await expect(editor.getByRole('link', { name: 'Користувачі' })).toHaveCount(0);

  const late = await fresh();
  await acceptOn(late, revokedLink, `${EDITOR_LOGIN}-x`, 'X');
  await late.getByRole('button', { name: 'Створити обліковий запис' }).click();
  await expect(late.getByRole('heading', { name: 'Запрошення недійсне' })).toBeVisible();

  // 5. What the database kept: only hashes, the right roles, the journal without tokens.
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    const roles = await db.user.findMany({
      where: { organizationId: org.id },
      select: { login: true, role: true },
      orderBy: { login: 'asc' },
    });
    expect(roles).toEqual([
      { login: OWNER_LOGIN, role: 'owner' },
      { login: EDITOR_LOGIN, role: 'editor' },
    ]);
    const token = new URLSearchParams(new URL(ownerLink).hash.slice(1)).get('token')!;
    const rows = await db.invitation.findMany({ where: { organizationId: org.id } });
    expect(JSON.stringify(rows)).not.toContain(token);
    const journal = await db.auditLog.findMany({ where: { organizationId: org.id } });
    expect(JSON.stringify(journal)).not.toContain(token);
    expect(journal.map((r) => r.action)).toEqual(
      expect.arrayContaining(['invitation.create', 'invitation.accept', 'invitation.revoke']),
    );
  } finally {
    await db.$disconnect();
  }
});

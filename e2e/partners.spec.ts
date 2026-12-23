// P6.3, P6.4 (ADR 0050): the owner creates a partner with a quota and a login; the partner signs in
// through the same superadmin, creates a client within the quota, is refused beyond it and sees only
// its own data; the owner enters an accrual and both see it in the report.
//
// Run: LD_LIBRARY_PATH=$HOME/pwlibs/root/usr/lib/x86_64-linux-gnu npx playwright test --project=chromium e2e/partners.spec.ts
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { base32Decode, totpCode, totpStep } from '../apps/server/src/platform/totp.js';
import { createPrisma } from '../apps/server/src/db.js';
import { loginGate } from './support/login-gate.js';
import { createStaff, signInToClients, STAFF_PASSWORD } from './support/platform-session.js';
import { stepUpViaApi } from './support/step-up.js';

const shots = path.resolve(import.meta.dirname, '..', 'docs', 'screenshots');
const RUN = Date.now().toString(36);
const OWNER = `partners-owner-${RUN}@platform.example`;
const LOGIN = `partners-login-${RUN}@partner.example`;
const PARTNER = `Партнер ${RUN}`;
const CLIENT = `Клініка партнера ${RUN}`;
const FOREIGN = `Чужа клініка ${RUN}`;

const serious = async (page: Page) =>
  (await new AxeBuilder({ page }).analyze()).violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );

const status = (page: Page, url: string) =>
  page.evaluate(async (path) => (await fetch(path)).status, url);

test('partner: quota, cabinet isolation, accrual and report', async ({ browser }) => {
  test.setTimeout(240_000);
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  const secret = createStaff(OWNER, 'owner');
  const foreign = await db.organization.create({ data: { name: FOREIGN } });

  const ownerContext = await browser.newContext({ locale: 'uk-UA' });
  const owner = await ownerContext.newPage();
  const partnerContext = await browser.newContext({ locale: 'uk-UA' });
  const person = await partnerContext.newPage();
  try {
    await owner.setViewportSize({ width: 1440, height: 1000 });
    await person.setViewportSize({ width: 1440, height: 1000 });
    await signInToClients(owner, OWNER, secret);
    await stepUpViaApi(owner, secret);

    // The owner creates the partner with a quota of one client, from the keyboard.
    await owner.getByRole('navigation').getByRole('link', { name: 'Партнери' }).click();
    await expect(owner.getByRole('heading', { level: 1, name: 'Партнери' })).toBeFocused();
    const add = owner.getByRole('button', { name: 'Новий партнер' });
    await add.focus();
    await owner.keyboard.press('Enter');
    const form = owner.getByRole('dialog', { name: 'Новий партнер' });
    await expect(form.getByLabel('Назва')).toBeFocused();
    await form.getByLabel('Назва').fill(PARTNER);
    await form.getByLabel('Квота: клієнтів').fill('1');
    await form.getByLabel('Квота: відкритих доступів').fill('2');
    await form.getByLabel('Тип винагороди').selectOption('commission');
    await form.getByLabel('Відсоток, %').fill('10');
    await form.getByLabel('Причина').fill('підписали договір');
    await form.getByRole('button', { name: 'Створити' }).click();
    await expect(owner.getByRole('heading', { level: 2, name: PARTNER })).toBeVisible();

    // A login for the partner: a one-time link, no mail in the test stack.
    await owner.getByRole('button', { name: 'Додати логін' }).click();
    const login = owner.getByRole('dialog', { name: /Новий логін партнера/ });
    await login.getByLabel('Email').fill(LOGIN);
    await login.getByLabel('Ім’я').fill('Керівник партнера');
    await login.getByLabel('Причина').fill('перша людина партнера');
    await login.getByRole('button', { name: /Створити/ }).click();
    const link = owner.getByRole('dialog', { name: `Посилання для ${LOGIN}` });
    const url = await link.getByLabel('Посилання для налаштування входу').inputValue();
    expect(url).toMatch(/\/setup#token=[A-Za-z0-9_-]{43}$/);
    await link.getByRole('button', { name: 'Готово' }).click();

    // The partner sets the access up and signs in: only its two sections exist.
    await person.goto(url);
    await person.getByLabel('Пароль', { exact: true }).fill(STAFF_PASSWORD);
    await person.getByLabel('Повторіть пароль').fill(STAFF_PASSWORD);
    await person.keyboard.press('Enter');
    const key = base32Decode(
      (await person.getByLabel('Ключ для ручного введення').innerText()).replaceAll(/\s/g, ''),
    );
    await person.getByLabel('Код із застосунку').fill(totpCode(key, totpStep(Date.now()) - 1));
    await loginGate();
    await person.keyboard.press('Enter');
    await expect(person.getByRole('heading', { name: 'Доступ активовано' })).toBeVisible();
    await person.goto(process.env.E2E_PLATFORM_URL!);
    await person.getByLabel('Email').fill(LOGIN);
    await person.getByLabel('Пароль').fill(STAFF_PASSWORD);
    await person.getByLabel('Код із застосунку').fill(totpCode(key, totpStep(Date.now())));
    await loginGate();
    await person.keyboard.press('Enter');
    await expect(person.getByRole('heading', { level: 1, name: 'Мої клієнти' })).toBeFocused();
    const nav = person.getByRole('navigation', { name: 'Розділи' }).getByRole('link');
    await expect(nav).toHaveText(['Мої клієнти', 'Мої продажі']);

    // A client within the quota is made by keyboard-reachable controls.
    await expect(person.getByText('Клієнтів: 0 з 1')).toBeVisible();
    await person.getByRole('button', { name: 'Новий клієнт' }).click();
    const created = person.getByRole('dialog', { name: 'Новий клієнт' });
    await created.getByLabel('Назва').fill(CLIENT);
    await created.getByLabel('Область').selectOption({ index: 2 });
    await created.getByLabel('Причина').fill('новий договір');
    await created.getByRole('button', { name: 'Створити' }).click();
    // The card announces what happened: the heading carries the text and has the focus.
    await expect(
      person.getByRole('heading', { level: 2, name: new RegExp(`${CLIENT}.*Клієнта створено`) }),
    ).toBeFocused();
    // A partner gives a trial only: `active` and a longer term are refused by the server.
    const clientId = decodeURIComponent(person.url().split('#/my-clients/')[1]!.split('?')[0]!);
    for (const body of [{ status: 'active' }, { endsOn: '2099-01-01' }]) {
      expect(
        await person.evaluate(
          async ([url, extra]) =>
            (
              await fetch(url as string, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  productCode: 'medical',
                  planId: 'x',
                  status: 'trial',
                  startsOn: '2026-12-29',
                  endsOn: '2026-12-31',
                  note: '',
                  reason: 'e2e',
                  ...(extra as object),
                }),
              })
            ).status,
          [`/api/platform/partner/clients/${clientId}/entitlements`, body] as const,
        ),
      ).toBe(400);
    }

    // Beyond the quota the server refuses and the answer is shown as it is.
    await person.getByRole('link', { name: '← Усі мої клієнти' }).click();
    await expect(person.getByText('Клієнтів: 1 з 1')).toBeVisible();
    await expect(person.getByText(/Квоту клієнтів вичерпано/)).toBeVisible();
    await person.getByRole('button', { name: 'Новий клієнт' }).click();
    const second = person.getByRole('dialog', { name: 'Новий клієнт' });
    await second.getByLabel('Назва').fill(`${CLIENT} 2`);
    await second.getByLabel('Область').selectOption({ index: 2 });
    await second.getByLabel('Причина').fill('ще один');
    await second.getByRole('button', { name: 'Створити' }).click();
    await expect(second.getByRole('alert')).toContainText('Квоту вичерпано');
    await second.getByRole('button', { name: 'Скасувати' }).click();
    await expect(person.getByRole('rowheader', { name: CLIENT })).toBeVisible();
    await expect(person.getByText(FOREIGN)).toHaveCount(0);
    expect(await serious(person)).toEqual([]);
    await person.screenshot({ path: path.join(shots, 'partners-cabinet-clients.png') });

    // Everything outside the cabinet is closed on the server, not only hidden.
    expect(await status(person, '/api/platform/clients')).toBe(403);
    expect(await status(person, '/api/platform/partners')).toBe(403);
    expect(await status(person, '/api/platform/team')).toBe(403);
    expect(await status(person, `/api/platform/partner/clients/${foreign.id}`)).toBe(404);
    await person.evaluate(() => {
      window.location.hash = '#/partners';
    });
    await expect(person.getByRole('heading', { level: 1, name: 'Мої клієнти' })).toBeVisible();

    // The owner enters an accrual: 10 % of 1 000 UAH (the card is loaded again: it has a client now).
    await owner.reload();
    await owner.getByRole('button', { name: 'Нарахувати', exact: true }).click();
    const accrual = owner.getByRole('dialog', { name: /Нарахування партнеру/ });
    await expect(accrual.getByLabel('Клієнт')).toContainText(CLIENT);
    await accrual.getByLabel('Сума продажу, грн').fill('1000');
    await expect(accrual.getByText('Буде нараховано: 100,00 грн')).toBeVisible();
    await accrual.getByLabel('Причина').fill('рахунок №1');
    await accrual.getByRole('button', { name: 'Нарахувати', exact: true }).click();
    const row = owner.getByRole('row', { name: new RegExp(CLIENT) }).last();
    await expect(row).toContainText('100,00 грн');
    await expect(row).toContainText('Нараховано');
    expect(await serious(owner)).toEqual([]);
    await owner.screenshot({ path: path.join(shots, 'partners-card.png'), fullPage: true });

    // The partner sees its own accrual and what is owed.
    await person
      .getByRole('navigation', { name: 'Розділи' })
      .getByRole('link', { name: 'Мої продажі' })
      .click();
    await expect(person.getByRole('heading', { level: 1, name: 'Мої продажі' })).toBeFocused();
    await expect(person.getByText('100,00 грн').first()).toBeVisible();
    await expect(
      person.getByRole('definition').filter({ hasText: '10 % (комісія)' }),
    ).toBeVisible();
    expect(await serious(person)).toEqual([]);
    await person.screenshot({
      path: path.join(shots, 'partners-cabinet-sales.png'),
      fullPage: true,
    });

    // The owner's report of all partners.
    await owner.getByRole('link', { name: '← Усі партнери' }).click();
    await owner.getByRole('link', { name: 'Звіт по партнерах' }).click();
    await expect(owner.getByRole('row', { name: new RegExp(PARTNER) })).toContainText('100,00 грн');
    expect(await serious(owner)).toEqual([]);
    await owner.screenshot({ path: path.join(shots, 'partners-report.png'), fullPage: true });
  } finally {
    await ownerContext.close();
    await partnerContext.close();
    await db.$disconnect();
  }
});

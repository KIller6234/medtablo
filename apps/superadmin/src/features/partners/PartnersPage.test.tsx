// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../../app/AuthProvider.js';
import { sectionsFor } from '../../app/sections.js';
import { errBody, json, makeUser, mockApi } from '../../test/helpers.js';
import { PartnersPage } from './PartnersPage.js';
import { parseRate } from './parts.js';

const partner = {
  id: 'p1',
  name: 'Ромашка',
  contactEmail: 'boss@romashka.example.org',
  note: '',
  status: 'active',
  maxClients: 3,
  maxAccesses: 5,
  rateKind: 'commission',
  rateBp: 1250,
  rateText: '12.5 %',
  suspendedAt: null,
  createdAt: '2026-12-01T10:00:00.000Z',
};
const list = {
  total: 1,
  page: 1,
  pageSize: 50,
  items: [{ ...partner, used: { clients: 2, accesses: 1 }, users: 1 }],
};
const card = {
  partner,
  used: { clients: 4, accesses: 1 },
  users: [{ id: 'u1', email: 'lead@romashka.example.org', name: 'Лід', state: 'active' }],
  clients: [
    { id: 'c1', name: 'Клініка 1', region: 10, createdAt: '2026-12-02T10:00:00.000Z', accesses: 1 },
  ],
};
const bucket = (n: number) => ({ count: n, baseKop: n * 10_000, amountKop: n * 1250 });
const report = {
  period: { from: null, to: null },
  clients: { total: 4, created: 1 },
  accessesGranted: 2,
  accruals: { accrued: bucket(2), paid: bucket(1), cancelled: bucket(0) },
  owedKop: 2500,
};
const accrual = {
  id: 'a1',
  entitlementId: null,
  productCode: null,
  baseKop: 10_000,
  rateKind: 'commission',
  rateBp: 1250,
  amountKop: 1250,
  status: 'accrued',
  source: 'manual',
  accruedOn: '2026-12-05',
  reason: 'продаж 1',
  paidAt: null,
  cancelledAt: null,
  organization: { id: 'c1', name: 'Клініка 1' },
  partner: { id: 'p1', name: 'Ромашка' },
};
const routes = (role: 'owner' | 'manager'): Parameters<typeof mockApi>[0] => ({
  'GET /api/platform/auth/me': () => json(200, { user: makeUser(role) }),
  'GET /api/platform/partners': () => json(200, list),
  'GET /api/platform/partners/p1': () => json(200, card),
  'GET /api/platform/partners/p1/report': () => json(200, report),
  'GET /api/platform/partners/p1/accruals': () =>
    json(200, { total: 1, page: 1, pageSize: 50, items: [accrual] }),
});
const renderPage = () =>
  render(
    <AuthProvider>
      <PartnersPage />
    </AuthProvider>,
  );
const dialog = () => screen.getByRole('dialog');
const sent = (fn: ReturnType<typeof mockApi>, key: string) =>
  fn.mock.calls
    .filter(([url, init]) => `${init?.method ?? 'GET'} ${url}` === key)
    .map(([, init]) => JSON.parse(String(init!.body)) as Record<string, unknown>);

beforeEach(() => {
  window.location.hash = '#/partners';
});
afterEach(() => vi.unstubAllGlobals());

describe('parseRate', () => {
  it.each([
    ['0', 0],
    ['12,5', 1250],
    ['12.50', 1250],
    ['100', 10_000],
    ['0.05', 5],
    [' 7 ', 700],
  ])('%s is %i', (text, bp) => expect(parseRate(text)).toBe(bp));
  it.each(['', '100.01', '101', '-1', '1.234', 'abc', '1,', '12%'])('refuses %j', (text) =>
    expect(parseRate(text)).toBeNull(),
  );
});

describe('sections', () => {
  it('the platform sees partners, a partner sees only its own two', () => {
    expect(sectionsFor('owner').map((s) => s.id)).toContain('partners');
    expect(sectionsFor('manager').map((s) => s.id)).toContain('partners');
    expect(sectionsFor('partner').map((s) => s.id)).toEqual(['my-clients', 'my-sales']);
    for (const role of ['owner', 'manager'] as const) {
      expect(sectionsFor(role).map((s) => s.id)).not.toContain('my-clients');
    }
  });
});

describe('the list', () => {
  it('shows quota use and the scheme, with a link to the card', async () => {
    mockApi(routes('manager'));
    renderPage();
    const row = (await screen.findByRole('rowheader', { name: 'Ромашка' })).closest('tr')!;
    expect(within(row).getByText('2 з 3')).toBeTruthy();
    expect(within(row).getByText('1 з 5')).toBeTruthy();
    expect(within(row).getByText('12,5 % (комісія)')).toBeTruthy();
    expect(within(row).getByRole('link', { name: 'Ромашка' }).getAttribute('href')).toBe(
      '#/partners/p1',
    );
  });

  it('creates a partner: checks the fields, asks a reason, sends the percentage in basis points', async () => {
    const fn = mockApi({
      ...routes('manager'),
      'POST /api/platform/partners': () => json(201, { id: 'p2' }),
    });
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Новий партнер' }));
    const d = within(dialog());
    await userEvent.type(d.getByLabelText('Причина'), 'підписали договір');
    await userEvent.click(d.getByRole('button', { name: 'Створити' }));
    expect(await d.findByText('Вкажіть назву')).toBeTruthy();
    expect(fn.mock.calls.some(([, i]) => i?.method === 'POST')).toBe(false);
    await userEvent.type(d.getByLabelText('Назва'), 'Нова фірма');
    await userEvent.clear(d.getByLabelText('Квота: клієнтів'));
    await userEvent.type(d.getByLabelText('Квота: клієнтів'), '7');
    await userEvent.clear(d.getByLabelText('Відсоток, %'));
    await userEvent.type(d.getByLabelText('Відсоток, %'), '101');
    await userEvent.click(d.getByRole('button', { name: 'Створити' }));
    expect(
      await d.findByText(/Від 0 до 100, не більше двох знаків/, { selector: 'span' }),
    ).toBeTruthy();
    await userEvent.clear(d.getByLabelText('Відсоток, %'));
    await userEvent.type(d.getByLabelText('Відсоток, %'), '7,5');
    await userEvent.click(d.getByRole('button', { name: 'Створити' }));
    await waitFor(() => expect(sent(fn, 'POST /api/platform/partners')).toHaveLength(1));
    expect(sent(fn, 'POST /api/platform/partners')[0]).toMatchObject({
      name: 'Нова фірма',
      maxClients: 7,
      rateBp: 750,
      rateKind: 'commission',
      reason: 'підписали договір',
    });
    await waitFor(() => expect(window.location.hash).toBe('#/partners/p2'));
  });
});

describe('the card', () => {
  beforeEach(() => {
    window.location.hash = '#/partners/p1';
  });

  it('shows the excess over the quota, the clients, the logins and the report', async () => {
    mockApi(routes('owner'));
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Ромашка' })).toBeTruthy();
    expect(screen.getByText(/4 з 3 — понад квоту/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Клініка 1' }).getAttribute('href')).toBe(
      '#/clients/c1',
    );
    expect(screen.getByRole('rowheader', { name: 'lead@romashka.example.org' })).toBeTruthy();
    expect((await screen.findAllByText('25,00 грн')).length).toBeGreaterThan(0); // owed
  });

  it('hides what only the owner may do from a manager', async () => {
    mockApi(routes('manager'));
    renderPage();
    await screen.findByRole('heading', { name: 'Ромашка' });
    await screen.findByRole('button', { name: 'Нарахувати' });
    for (const name of ['Призупинити', 'Видалити', 'Додати логін']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect(screen.queryByRole('button', { name: /^Оплачено/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Змінити квоту й схему' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Нарахувати' })).toBeTruthy();
  });

  it('accrues: previews the amount from the rate, sends kopiykas and a reason', async () => {
    const fn = mockApi({
      ...routes('manager'),
      'POST /api/platform/partners/p1/accruals': () => json(201, { id: 'a2', amountKop: 1543 }),
    });
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Нарахувати' }));
    const d = within(dialog());
    await userEvent.type(d.getByLabelText('Причина'), 'рахунок 17');
    await userEvent.click(d.getByRole('button', { name: 'Нарахувати' }));
    expect(await d.findByText(/Сума від 0,01 до 20 000 000 грн/)).toBeTruthy();
    await userEvent.type(d.getByLabelText('Сума продажу, грн'), '123,45');
    // The live region waits for a pause in the typing.
    expect(await d.findByText('Буде нараховано: 15,43 грн')).toBeTruthy(); // 1543.125 kop
    await userEvent.click(d.getByRole('button', { name: 'Нарахувати' }));
    await waitFor(() =>
      expect(sent(fn, 'POST /api/platform/partners/p1/accruals')).toEqual([
        { clientId: 'c1', entitlementId: null, baseKop: 12_345, reason: 'рахунок 17' },
      ]),
    );
  });

  it('refuses a base that is zero or over the limit', async () => {
    mockApi(routes('manager'));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Нарахувати' }));
    const d = within(dialog());
    for (const bad of ['0', '20000000,01', 'abc']) {
      await userEvent.clear(d.getByLabelText('Сума продажу, грн'));
      await userEvent.type(d.getByLabelText('Сума продажу, грн'), bad);
      await userEvent.type(d.getByLabelText('Причина'), 'x');
      await userEvent.click(d.getByRole('button', { name: 'Нарахувати' }));
      expect(await d.findByText(/Сума від 0,01 до 20 000 000 грн/)).toBeTruthy();
    }
  });

  it('the owner marks an accrual paid with a reason; the server answer is shown as it is', async () => {
    const fn = mockApi({
      ...routes('owner'),
      'POST /api/platform/partners/p1/accruals/a1/paid': () =>
        json(409, errBody('accrual_not_open', 'Нарахування вже оплачено або скасовано')),
    });
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /^Оплачено: Клініка 1/ }));
    const d = within(dialog());
    await userEvent.type(d.getByLabelText('Причина'), 'виписка 12');
    await userEvent.click(d.getByRole('button', { name: 'Оплачено' }));
    expect(await d.findByText('Нарахування вже оплачено або скасовано')).toBeTruthy();
    expect(sent(fn, 'POST /api/platform/partners/p1/accruals/a1/paid')).toEqual([
      { reason: 'виписка 12' },
    ]);
  });

  it('suspends with a reason and says what happens', async () => {
    const fn = mockApi({
      ...routes('owner'),
      'POST /api/platform/partners/p1/suspend': () => json(200, { ok: true }),
    });
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Призупинити' }));
    expect(within(dialog()).getByText(/Клієнти й доступи лишаються без змін/)).toBeTruthy();
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Призупинити' }));
    expect(await within(dialog()).findByRole('alert')).toBeTruthy(); // no reason, nothing sent
    expect(sent(fn, 'POST /api/platform/partners/p1/suspend')).toHaveLength(0);
    await userEvent.type(within(dialog()).getByLabelText('Причина'), 'не звітує');
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Призупинити' }));
    await waitFor(() =>
      expect(sent(fn, 'POST /api/platform/partners/p1/suspend')).toEqual([{ reason: 'не звітує' }]),
    );
  });
});

describe('accessibility of the period form, the report and the unavailable action', () => {
  it('a wrong range is announced at both dates and the focus goes to the first date; the form stays', async () => {
    mockApi(routes('manager'));
    window.location.hash = '#/partners/report';
    renderPage();
    const form = await screen.findByRole('form', { name: 'Період' });
    const from = within(form).getByLabelText('З дати');
    const to = within(form).getByLabelText('По дату');
    await userEvent.type(from, '2026-12-10');
    await userEvent.type(to, '2026-12-01');
    await userEvent.click(within(form).getByRole('button', { name: 'Показати' }));
    expect((await within(form).findByRole('alert')).textContent).toBe(
      'Кінець періоду раніше за початок',
    );
    expect(from.getAttribute('aria-invalid')).toBe('true');
    expect(to.getAttribute('aria-invalid')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(from));
    expect(window.location.hash).toBe('#/partners/report');
    expect(screen.getByRole('form', { name: 'Період' })).toBe(form);
  });

  it('a good range keeps the same form (and the focus on its button) and says the period', async () => {
    mockApi({
      ...routes('manager'),
      'GET /api/platform/partners/report?from=2026-12-01&to=2026-12-31': () =>
        json(200, { period: { from: '2026-12-01', to: '2026-12-31' }, items: [], total: allTotal }),
      'GET /api/platform/partners/report': () =>
        json(200, { period: { from: null, to: null }, items: [], total: allTotal }),
    });
    window.location.hash = '#/partners/report';
    renderPage();
    const form = await screen.findByRole('form', { name: 'Період' });
    await userEvent.type(within(form).getByLabelText('З дати'), '2026-12-01');
    await userEvent.type(within(form).getByLabelText('По дату'), '2026-12-31');
    const button = within(form).getByRole('button', { name: 'Показати' });
    await userEvent.click(button);
    expect(await screen.findByText('Період: з 01.12.2026 по 31.12.2026')).toBeTruthy();
    expect(screen.getByRole('form', { name: 'Період' })).toBe(form);
    expect(document.activeElement).toBe(button);
  });

  it('the report of all partners has separate columns for the clients and a labelled totals row', async () => {
    mockApi({
      ...routes('manager'),
      'GET /api/platform/partners/report': () =>
        json(200, {
          period: { from: null, to: null },
          items: [
            {
              partner: {
                id: 'p1',
                name: 'Ромашка',
                status: 'active',
                rateKind: 'commission',
                rateBp: 1250,
              },
              ...report,
            },
          ],
          total: allTotal,
        }),
    });
    window.location.hash = '#/partners/report';
    renderPage();
    const table = await screen.findByRole('table', { name: 'Звіт по партнерах за період' });
    const heads = within(table)
      .getAllByRole('columnheader')
      .map((h) => h.textContent);
    expect(heads).toContain('Клієнтів');
    expect(heads).toContain('Нових за період');
    const total = within(table).getByRole('rowheader', { name: 'Разом' }).closest('tr')!;
    const labels = [...total.querySelectorAll('td')].map((td) => td.getAttribute('data-label'));
    expect(labels).toEqual(['Нараховано', 'Виплачено', 'Скасовано']);
  });

  it('"Нарахувати" is unavailable, not removed, while the partner has no client; it says why', async () => {
    mockApi({
      ...routes('manager'),
      'GET /api/platform/partners/p1': () => json(200, { ...card, clients: [] }),
    });
    window.location.hash = '#/partners/p1';
    renderPage();
    const button = await screen.findByRole('button', { name: 'Нарахувати' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.getAttribute('aria-describedby')).toBeTruthy();
    expect(screen.getByText('Спершу призначте партнеру клієнта')).toBeTruthy();
    await userEvent.click(button);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

const allTotal = {
  accrued: bucket(2),
  paid: bucket(1),
  cancelled: bucket(0),
};

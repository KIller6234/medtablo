// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../../app/AuthProvider.js';
import { errBody, json, makeUser, mockApi } from '../../test/helpers.js';
import { MyClientsPage } from './MyClientsPage.js';
import { MySalesPage } from './MySalesPage.js';

const overview = (used: number) => ({
  partner: {
    id: 'p1',
    name: 'Ромашка',
    quota: { maxClients: 2, maxAccesses: 3 },
    used: { clients: used, accesses: 1 },
    scheme: { kind: 'commission', rateBp: 1000, text: '10 %' },
  },
});
const mine = {
  total: 1,
  page: 1,
  pageSize: 50,
  items: [
    {
      id: 'c1',
      name: 'Клініка 1',
      edrpou: '12345678',
      region: 10,
      createdAt: '2026-12-02T10:00:00.000Z',
      accesses: [{ productCode: 'medical', status: 'trial', endsOn: '2026-12-30' }],
    },
  ],
};
const options = {
  today: '2026-12-08',
  maxEnd: '2027-01-07',
  trialDays: 30,
  regions: ['Автономна Республіка Крим', 'Вінницька'],
  products: [{ code: 'medical', name: 'МедТабло' }],
  plans: [
    {
      id: 'pl1',
      name: 'Старт',
      productCodes: ['medical'],
      period: 'month',
      limits: { screens: 4, branches: 2, users: 6 },
      defaultOptions: ['queue'],
    },
  ],
};
const card = {
  client: {
    id: 'c1',
    name: 'Клініка 1',
    edrpou: '12345678',
    region: 10,
    contacts: { person: 'Іван' },
    createdAt: '2026-12-02T10:00:00.000Z',
  },
  accesses: [],
};
const routes = (used = 1): Parameters<typeof mockApi>[0] => ({
  'GET /api/platform/auth/me': () => json(200, { user: makeUser('partner') }),
  'GET /api/platform/partner/overview': () => json(200, overview(used)),
  'GET /api/platform/partner/clients': () => json(200, mine),
  'GET /api/platform/partner/clients/options': () => json(200, options),
  'GET /api/platform/partner/clients/c1': () => json(200, card),
});
const renderPage = () =>
  render(
    <AuthProvider>
      <MyClientsPage />
    </AuthProvider>,
  );
const sent = (fn: ReturnType<typeof mockApi>, key: string) =>
  fn.mock.calls
    .filter(([url, init]) => `${init?.method ?? 'GET'} ${url}` === key)
    .map(([, init]) => JSON.parse(String(init!.body)) as Record<string, unknown>);
const dialog = () => within(screen.getByRole('dialog'));
/** The button is unavailable (aria-disabled) until the plans are loaded; then it opens the form. */
const openGrant = async () => {
  const button = await screen.findByRole('button', { name: 'Видати доступ' });
  await waitFor(() => expect(button.getAttribute('aria-disabled')).toBe('false'));
  await userEvent.click(button);
};

beforeEach(() => {
  window.location.hash = '#/my-clients';
});
afterEach(() => vi.unstubAllGlobals());

describe('my clients', () => {
  it('lists only what the server returns and says how much of the quota is used', async () => {
    mockApi(routes());
    renderPage();
    expect(await screen.findByRole('link', { name: 'Клініка 1' })).toBeTruthy();
    expect(await screen.findByText('Клієнтів: 1 з 2')).toBeTruthy();
    expect(screen.queryByText(/Квоту клієнтів вичерпано/)).toBeNull();
  });

  it('warns when the quota is full, and shows the server error if a client is still refused', async () => {
    const fn = mockApi({
      ...routes(2),
      'POST /api/platform/partner/clients': () =>
        json(
          409,
          errBody(
            'quota_clients_exceeded',
            'Квоту вичерпано: 2 з 2 клієнтів. Зверніться до адміністрації платформи',
          ),
        ),
    });
    renderPage();
    expect(await screen.findByText(/Квоту клієнтів вичерпано/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Новий клієнт' }));
    const d = dialog();
    await userEvent.type(d.getByLabelText('Назва'), 'Ще клініка');
    await d.findByRole('option', { name: 'Вінницька' });
    await userEvent.selectOptions(d.getByLabelText('Область'), '1');
    await userEvent.type(d.getByLabelText('Причина'), 'новий договір');
    await userEvent.click(d.getByRole('button', { name: 'Створити' }));
    expect(await d.findByText(/Квоту вичерпано: 2 з 2 клієнтів/)).toBeTruthy();
    expect(sent(fn, 'POST /api/platform/partner/clients')[0]).toMatchObject({
      name: 'Ще клініка',
      region: 1,
      edrpou: null,
      reason: 'новий договір',
    });
  });

  it('checks the ЄДРПОУ and the region before it sends anything', async () => {
    const fn = mockApi(routes());
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Новий клієнт' }));
    const d = dialog();
    await userEvent.type(d.getByLabelText('Назва'), 'X');
    await userEvent.type(d.getByLabelText('ЄДРПОУ'), '123');
    await userEvent.type(d.getByLabelText('Причина'), 'r');
    await userEvent.click(d.getByRole('button', { name: 'Створити' }));
    expect(await d.findByText('ЄДРПОУ — 8 або 10 цифр')).toBeTruthy();
    expect(d.getByText('Заповніть поле')).toBeTruthy();
    expect(sent(fn, 'POST /api/platform/partner/clients')).toHaveLength(0);
  });

  it('grants access by plan: limits are shown from the plan and never typed', async () => {
    const fn = mockApi({
      ...routes(),
      'POST /api/platform/partner/clients/c1/entitlements': () => json(201, { id: 'e1' }),
    });
    window.location.hash = '#/my-clients/c1';
    renderPage();
    await openGrant();
    const d = dialog();
    expect(
      await d.findByRole('option', { name: /Старт \(екранів 4, філій 2, користувачів 6\)/ }),
    ).toBeTruthy();
    expect(d.queryByLabelText(/Ліміт|Ціна|Знижка/)).toBeNull();
    // A partner gives a trial only: there is no choice of the status.
    expect(d.queryByLabelText('Статус')).toBeNull();
    expect(d.getByText(/лише пробний доступ не довше 30 днів/)).toBeTruthy();
    await userEvent.type(d.getByLabelText('Кінець'), '2027-01-05');
    await userEvent.type(d.getByLabelText('Причина'), 'тріал для клініки');
    await userEvent.click(d.getByRole('button', { name: 'Видати' }));
    await waitFor(() =>
      expect(sent(fn, 'POST /api/platform/partner/clients/c1/entitlements')).toEqual([
        {
          productCode: 'medical',
          planId: 'pl1',
          status: 'trial',
          startsOn: '2026-12-08',
          endsOn: '2027-01-05',
          note: '',
          reason: 'тріал для клініки',
        },
      ]),
    );
  });

  it('refuses an end after the allowed 30 days', async () => {
    const fn = mockApi(routes());
    window.location.hash = '#/my-clients/c1';
    renderPage();
    await openGrant();
    const d = dialog();
    await userEvent.type(await d.findByLabelText('Кінець'), '2030-01-01');
    await userEvent.type(d.getByLabelText('Причина'), 'r');
    await userEvent.click(d.getByRole('button', { name: 'Видати' }));
    expect(await d.findByText(/не пізніше 07\.01\.2027/)).toBeTruthy();
    expect(sent(fn, 'POST /api/platform/partner/clients/c1/entitlements')).toHaveLength(0);
  });
});

describe('my sales', () => {
  it('shows the quota, the scheme, what is owed and the accruals', async () => {
    const bucket = { count: 1, baseKop: 10_000, amountKop: 1000 };
    mockApi({
      'GET /api/platform/auth/me': () => json(200, { user: makeUser('partner') }),
      'GET /api/platform/partner/overview': () => json(200, overview(1)),
      'GET /api/platform/partner/report': () =>
        json(200, {
          period: { from: null, to: null },
          clients: { total: 1, created: 1 },
          accessesGranted: 1,
          accruals: {
            accrued: bucket,
            paid: { count: 0, baseKop: 0, amountKop: 0 },
            cancelled: { count: 0, baseKop: 0, amountKop: 0 },
          },
          owedKop: 1000,
        }),
      'GET /api/platform/partner/accruals': () =>
        json(200, { total: 0, page: 1, pageSize: 50, items: [] }),
    });
    render(
      <AuthProvider>
        <MySalesPage />
      </AuthProvider>,
    );
    expect(await screen.findByText('10,00 грн', { selector: 'strong' })).toBeTruthy();
    expect(screen.getByText('10 % (комісія)')).toBeTruthy();
    expect(await screen.findByText('Нарахувань за цими умовами немає.')).toBeTruthy();
  });
});

describe('the card and the accruals of a partner', () => {
  it('after a client is created the card says so and the heading carries the text', async () => {
    mockApi(routes());
    window.location.hash = '#/my-clients/c1?created=1';
    renderPage();
    const heading = await screen.findByRole('heading', { level: 2, name: /Клініка 1/ });
    expect(heading.textContent).toContain('Клієнта створено.');
    expect(screen.getByRole('status', { name: '' }).textContent).toBe('Клієнта створено.');
  });

  it('the accruals show no reason; a moved client is named as moved, not by name', async () => {
    const bucket = { count: 0, baseKop: 0, amountKop: 0 };
    mockApi({
      'GET /api/platform/auth/me': () => json(200, { user: makeUser('partner') }),
      'GET /api/platform/partner/overview': () => json(200, overview(1)),
      'GET /api/platform/partner/report': () =>
        json(200, {
          period: { from: null, to: null },
          clients: { total: 1, created: 1 },
          accessesGranted: 0,
          accruals: { accrued: bucket, paid: bucket, cancelled: bucket },
          owedKop: 0,
        }),
      'GET /api/platform/partner/accruals': () =>
        json(200, {
          total: 1,
          page: 1,
          pageSize: 50,
          items: [
            {
              id: 'a1',
              productCode: null,
              baseKop: 10_000,
              rateKind: 'commission',
              rateBp: 1000,
              amountKop: 1000,
              status: 'accrued',
              accruedOn: '2026-12-05',
              paidAt: null,
              cancelledAt: null,
              organization: null,
            },
          ],
        }),
    });
    render(
      <AuthProvider>
        <MySalesPage />
      </AuthProvider>,
    );
    expect(await screen.findByText('Клієнта передано іншому партнеру')).toBeTruthy();
    expect(screen.queryByRole('columnheader', { name: 'Підстава' })).toBeNull();
  });
});

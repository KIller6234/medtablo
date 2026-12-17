// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errBody, json, mockApi } from '../../test/helpers.js';
import { ClientsPage } from './ClientsPage.js';
import { parseMoney } from './format.js';
import { card, list, options } from './fixtures.js';

type Routes = Parameters<typeof mockApi>[0];
const base: Routes = {
  'GET /api/platform/clients/options': () => json(200, options),
  'GET /api/platform/clients?': () => json(200, list),
  'GET /api/platform/clients/c1': () => json(200, card),
  'GET /api/platform/clients/c1/history?page=1': () =>
    json(200, {
      total: 1,
      page: 1,
      pageSize: 50,
      items: [
        {
          id: 'h1',
          at: '2026-12-08T10:00:00.000Z',
          actor: 'owner@example.org',
          action: 'entitlement.extend',
          entityId: 'e1',
          reason: 'оплата за рахунком',
          before: { status: 'suspended', endsOn: '2026-12-31' },
          after: { status: 'active', endsOn: '2027-01-31' },
        },
      ],
    }),
};

const sent = (fetchMock: ReturnType<typeof mockApi>, method: string) =>
  fetchMock.mock.calls
    .filter(([, init]) => init?.method === method)
    .map(([url, init]) => [url, JSON.parse(String(init!.body))]);

beforeEach(() => {
  window.location.hash = '#/clients';
  document.title = '';
});
afterEach(() => vi.unstubAllGlobals());

describe('list', () => {
  it('shows the clients with their accesses and the badge of no subscription', async () => {
    mockApi(base);
    render(<ClientsPage />);
    const row = (await screen.findByRole('link', { name: 'Поліклініка № 1' })).closest('tr')!;
    expect(row.textContent).toContain('12345678');
    expect(row.textContent).toContain('Київська');
    expect(within(row).getByText('Без підписки')).toBeTruthy();
    expect(document.title).toBe('Клієнти — МедТабло суперадмінка');
  });

  it('puts the filters into the address and asks the server with them', async () => {
    const fetchMock = mockApi({
      ...base,
      'GET /api/platform/clients?search=%D0%BF%D0%BE%D0%BB%D1%96&status=suspended&region=10': () =>
        json(200, { ...list, total: 0, items: [] }),
    });
    render(<ClientsPage />);
    await screen.findByRole('link', { name: 'Поліклініка № 1' });
    await userEvent.type(screen.getByLabelText('Пошук: назва або ЄДРПОУ'), 'полі');
    await userEvent.selectOptions(screen.getByLabelText('Статус доступу'), 'suspended');
    await userEvent.selectOptions(screen.getByLabelText('Область'), '10');
    await userEvent.click(screen.getByRole('button', { name: 'Знайти' }));
    expect(await screen.findByText('Клієнтів за цими умовами немає.')).toBeTruthy();
    expect(window.location.hash).toContain('status=suspended');
    expect(fetchMock.mock.calls.at(-1)![0]).toContain('region=10');
  });

  it('says why it failed and offers a retry', async () => {
    let up = false;
    mockApi({
      ...base,
      'GET /api/platform/clients?': () =>
        up ? json(200, list) : json(500, errBody('internal_error', 'Внутрішня помилка сервера')),
    });
    render(<ClientsPage />);
    expect((await screen.findByRole('alert')).textContent).toContain('Внутрішня помилка сервера');
    up = true;
    await userEvent.click(screen.getByRole('button', { name: 'Спробувати ще раз' }));
    expect(await screen.findByRole('link', { name: 'Поліклініка № 1' })).toBeTruthy();
  });
});

describe('new client', () => {
  it('does not send an incomplete form and points at the first wrong field', async () => {
    window.location.hash = '#/clients/new';
    const fetchMock = mockApi(base);
    render(<ClientsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Створити клієнта' }));
    const name = screen.getByLabelText('Назва');
    expect(name.getAttribute('aria-invalid')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(name));
    expect(sent(fetchMock, 'POST')).toEqual([]);
    expect(document.title).toBe('Новий клієнт — МедТабло суперадмінка');
  });

  it('creates and opens the card', async () => {
    window.location.hash = '#/clients/new';
    const fetchMock = mockApi({
      ...base,
      'POST /api/platform/clients': () => json(201, { id: 'c1' }),
    });
    render(<ClientsPage />);
    await userEvent.type(await screen.findByLabelText('Назва'), ' Нова лікарня ');
    await userEvent.type(screen.getByLabelText('ЄДРПОУ'), '87654321');
    await userEvent.selectOptions(screen.getByLabelText('Область'), '10');
    await userEvent.type(screen.getByLabelText('Причина'), 'договір 3');
    await userEvent.click(screen.getByRole('button', { name: 'Створити клієнта' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Поліклініка № 1' })).toBeTruthy();
    expect(sent(fetchMock, 'POST')).toEqual([
      [
        '/api/platform/clients',
        {
          name: 'Нова лікарня',
          edrpou: '87654321',
          region: 10,
          contacts: { person: '', phone: '', email: '' },
          reason: 'договір 3',
        },
      ],
    ]);
    await waitFor(() => expect(document.title).toBe('Поліклініка № 1 — МедТабло суперадмінка'));
  });

  it('says the address is optional, and sends a typed one', async () => {
    window.location.hash = '#/clients/new';
    const fetchMock = mockApi({
      ...base,
      'POST /api/platform/clients': () => json(201, { id: 'c1' }),
    });
    render(<ClientsPage />);
    const slug = await screen.findByLabelText('Коротка адреса (латиницею)');
    expect(screen.getByText(/Необов’язково/)).toBeTruthy();
    await userEvent.type(screen.getByLabelText('Назва'), 'Нова');
    await userEvent.selectOptions(screen.getByLabelText('Область'), '10');
    await userEvent.type(screen.getByLabelText('Причина'), 'договір');
    const submit = screen.getByRole('button', { name: 'Створити клієнта' });
    await userEvent.type(slug, 'Ab');
    await userEvent.click(submit);
    expect(slug.getAttribute('aria-invalid')).toBe('true');
    expect(sent(fetchMock, 'POST')).toEqual([]);
    await userEvent.clear(slug);
    await userEvent.type(slug, 'nova-1');
    await userEvent.click(submit);
    await waitFor(() => expect(sent(fetchMock, 'POST')).toHaveLength(1));
    expect(sent(fetchMock, 'POST')[0]?.[1]).toMatchObject({ slug: 'nova-1' });
  });
});

describe('address', () => {
  it.each(['#/clients/%', '#/clients/%E0%A4%A/grant'])(
    'opens the list for the malformed %s',
    async (hash) => {
      window.location.hash = hash;
      mockApi(base);
      render(<ClientsPage />);
      expect(await screen.findByRole('link', { name: 'Поліклініка № 1' })).toBeTruthy();
    },
  );
});

describe('card', () => {
  beforeEach(() => {
    window.location.hash = '#/clients/c1';
  });

  it('shows the sections, the address and the history', async () => {
    mockApi(base);
    render(<ClientsPage />);
    expect(await screen.findByText('https://boards.example.org/organization/uuid-1')).toBeTruthy();
    // The board is one page for everybody, at the root of the same site.
    expect(screen.getByText('https://boards.example.org/')).toBeTruthy();
    for (const name of ['Доступи', 'Філії', 'Екрани', 'Користувачі', 'Історія змін']) {
      expect(screen.getByRole('heading', { level: 3, name })).toBeTruthy();
    }
    const history = (await screen.findByText('оплата за рахунком')).closest('tr')!;
    expect(history.textContent).toContain('Продовжено доступ');
    expect(history.textContent).toContain('Кінець: 31.12.2026');
    expect(history.textContent).toContain('Статус: Активний');
  });

  it('writes contacts in the history as text', async () => {
    mockApi({
      ...base,
      'GET /api/platform/clients/c1/history?page=1': () =>
        json(200, {
          total: 1,
          page: 1,
          pageSize: 50,
          items: [
            {
              id: 'h2',
              at: '2026-12-08T10:00:00.000Z',
              actor: 'owner@example.org',
              action: 'client.create',
              entityId: 'c1',
              reason: 'новий договір',
              before: null,
              after: { contacts: { person: 'Олена', phone: '+380' } },
            },
          ],
        }),
    });
    render(<ClientsPage />);
    const row = (await screen.findByText('новий договір')).closest('tr')!;
    expect(row.textContent).toContain('Контакти: Олена, +380');
  });

  it('writes which contacts were filled in', async () => {
    mockApi({
      ...base,
      'GET /api/platform/clients/c1/history?page=1': () =>
        json(200, {
          total: 1,
          page: 1,
          pageSize: 50,
          items: [
            {
              id: 'h3',
              at: '2026-12-08T10:00:00.000Z',
              actor: 'owner@example.org',
              action: 'client.create',
              entityId: 'c1',
              reason: 'новий договір',
              before: null,
              after: { contacts: ['person', 'email'] },
            },
          ],
        }),
    });
    render(<ClientsPage />);
    const row = (await screen.findByText('новий договір')).closest('tr')!;
    expect(row.textContent).toContain('Контакти: Контактна особа, Email контакту');
  });

  it('copies the clinic address', async () => {
    const user = userEvent.setup();
    mockApi(base);
    render(<ClientsPage />);
    await user.click(await screen.findByRole('button', { name: 'Копіювати: Постійна адреса' }));
    expect(await navigator.clipboard.readText()).toBe(
      'https://boards.example.org/organization/uuid-1',
    );
    expect(screen.getByText('Адресу скопійовано')).toBeTruthy();
  });

  it('extends with a period and a comment; the closed access has no actions', async () => {
    const fetchMock = mockApi({
      ...base,
      'POST /api/platform/clients/c1/entitlements/e1/extend': () =>
        json(200, { endsOn: '2027-04-30' }),
    });
    render(<ClientsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Продовжити' }));
    const dialog = screen.getByRole('dialog', { name: 'Продовжити доступ' });
    expect(dialog.textContent).toContain('Строк рахується від 31.01.2027');
    await userEvent.click(within(dialog).getByLabelText('3 місяці'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Продовжити' }));
    expect(within(dialog).getByRole('alert').textContent).toBe('Додайте коментар');
    expect(sent(fetchMock, 'POST')).toEqual([]);
    await userEvent.type(within(dialog).getByLabelText('Коментар'), 'рахунок 5');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Продовжити' }));
    expect(await screen.findByText('Доступ продовжено до 30.04.2027')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sent(fetchMock, 'POST')).toEqual([
      [
        '/api/platform/clients/c1/entitlements/e1/extend',
        { months: 3, currentEndsAt: '2027-01-31T21:59:59.999Z', reason: 'рахунок 5' },
      ],
    ]);
    expect(screen.getAllByRole('button', { name: 'Змінити статус' })).toHaveLength(1);
  });

  it('changes a status with a reason and keeps the dialog open on a server error', async () => {
    mockApi({
      ...base,
      'POST /api/platform/clients/c1/entitlements/e1/status': () =>
        json(409, errBody('write_conflict', 'Дані змінилися одночасно, оновіть сторінку')),
    });
    render(<ClientsPage />);
    const opener = await screen.findByRole('button', { name: 'Змінити статус' });
    await userEvent.click(opener);
    const dialog = screen.getByRole('dialog', { name: 'Змінити статус' });
    await userEvent.selectOptions(within(dialog).getByLabelText('Новий статус'), 'suspended');
    await userEvent.type(within(dialog).getByLabelText('Причина'), 'борг');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Змінити статус' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'Дані змінилися одночасно, оновіть сторінку',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Скасувати' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('explains that an expired access must be extended before its status is changed back', async () => {
    const expired = {
      ...card,
      accesses: [
        { ...card.accesses[0]!, status: 'suspended' as const, endsAt: '2026-06-30T20:59:59.999Z' },
      ],
    };
    mockApi({
      ...base,
      'GET /api/platform/clients/c1': () => json(200, expired),
      'POST /api/platform/clients/c1/entitlements/e1/status': () =>
        json(409, errBody('end_in_past', 'Строк доступу вже закінчився: спочатку продовжте строк')),
    });
    render(<ClientsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Змінити статус' }));
    const dialog = screen.getByRole('dialog', { name: 'Змінити статус' });
    expect(dialog.textContent).toContain('спершу продовжте строк');
    await userEvent.selectOptions(within(dialog).getByLabelText('Новий статус'), 'active');
    await userEvent.type(within(dialog).getByLabelText('Причина'), 'оплата');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Змінити статус' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('продовжте строк');
  });

  it('appoints an owner from the administrators only', async () => {
    const fetchMock = mockApi({
      ...base,
      'POST /api/platform/clients/c1/owner': () => json(200, { ok: true }),
    });
    render(<ClientsPage />);
    const buttons = await screen.findAllByRole('button', { name: /Призначити власником/ });
    expect(buttons).toHaveLength(1);
    await userEvent.click(buttons[0]!);
    const dialog = screen.getByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('Причина'), 'лист');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Зберегти' }));
    expect(await screen.findByText('Збережено')).toBeTruthy();
    expect(sent(fetchMock, 'POST')).toEqual([
      ['/api/platform/clients/c1/owner', { userId: 'u1', reason: 'лист' }],
    ]);
  });
});

describe('grant form', () => {
  beforeEach(() => {
    window.location.hash = '#/clients/c1/grant';
  });

  it('fills limits from the plan and sends kopiykas, days and chosen branches', async () => {
    const fetchMock = mockApi({
      ...base,
      'POST /api/platform/clients/c1/entitlements': () => json(201, { id: 'e9' }),
    });
    render(<ClientsPage />);
    await userEvent.selectOptions(await screen.findByLabelText('Продукт'), 'medical');
    await userEvent.selectOptions(screen.getByLabelText('Тариф'), 'p1');
    expect((screen.getByLabelText('Екрани') as HTMLInputElement).value).toBe('2');
    expect((screen.getByLabelText('Ціна, грн') as HTMLInputElement).value).toBe('490');
    await userEvent.type(screen.getByLabelText('Кінець (включно)'), '2027-03-31');
    await userEvent.click(screen.getByLabelText('Вибрані філії'));
    await userEvent.click(screen.getByRole('button', { name: 'Видати доступ' }));
    expect(sent(fetchMock, 'POST')).toEqual([]);
    await userEvent.click(screen.getByLabelText('Корпус 2'));
    await userEvent.type(screen.getByLabelText('Причина'), 'договір');
    await userEvent.click(screen.getByRole('button', { name: 'Видати доступ' }));
    await waitFor(() => expect(window.location.hash).toBe('#/clients/c1'));
    expect(sent(fetchMock, 'POST')).toEqual([
      [
        '/api/platform/clients/c1/entitlements',
        {
          productCode: 'medical',
          planId: 'p1',
          kind: 'subscription',
          status: 'active',
          startsOn: '2026-12-08',
          endsOn: '2027-03-31',
          limits: { screens: 2, branches: 1, users: 3 },
          options: ['queue'],
          branchIds: ['b1'],
          priceKop: 49_000,
          discountPct: 0,
          note: '',
          reason: 'договір',
        },
      ],
    ]);
  });

  it('shows what the clinic has and asks to confirm a limit below it', async () => {
    const fetchMock = mockApi({
      ...base,
      'POST /api/platform/clients/c1/entitlements': () => json(201, { id: 'e9' }),
    });
    render(<ClientsPage />);
    await userEvent.selectOptions(await screen.findByLabelText('Продукт'), 'medical');
    expect(screen.getByText('Зараз у клієнта: екранів 1, філій 1, користувачів 2.')).toBeTruthy();
    await userEvent.click(screen.getByLabelText('Без підписки (безстроково, для пілотів і своїх)'));
    await userEvent.type(screen.getByLabelText('Екрани'), '0');
    await userEvent.type(screen.getByLabelText('Філії'), '1');
    await userEvent.type(screen.getByLabelText('Користувачі'), '1');
    await userEvent.type(screen.getByLabelText('Причина'), 'договір');
    expect(screen.getByRole('status').textContent).toContain('Екрани: ліміт 0, зараз 1');
    expect(screen.getByRole('status').textContent).toContain('Користувачі: ліміт 1, зараз 2');
    expect(screen.getByRole('status').textContent).not.toContain('Філії');
    const confirm = () => screen.getByLabelText('Підтверджую ліміти, нижчі за наявну кількість');
    await userEvent.click(screen.getByRole('button', { name: 'Видати доступ' }));
    expect(sent(fetchMock, 'POST')).toEqual([]);
    await waitFor(() => expect(document.activeElement).toBe(confirm()));
    // A changed limit needs a new confirmation.
    await userEvent.click(confirm());
    expect(screen.queryByRole('alert')).toBeNull();
    await userEvent.clear(screen.getByLabelText('Користувачі'));
    await userEvent.type(screen.getByLabelText('Користувачі'), '0');
    expect((confirm() as HTMLInputElement).checked).toBe(false);
    await userEvent.click(confirm());
    await userEvent.click(screen.getByRole('button', { name: 'Видати доступ' }));
    await waitFor(() => expect(window.location.hash).toBe('#/clients/c1'));
    expect(sent(fetchMock, 'POST')).toHaveLength(1);
  });

  it('offers only products on sale and has no end date without a subscription', async () => {
    mockApi(base);
    render(<ClientsPage />);
    const product = await screen.findByLabelText('Продукт');
    expect(within(product).queryByRole('option', { name: 'Спорт' })).toBeNull();
    await userEvent.click(screen.getByLabelText('Без підписки (безстроково, для пілотів і своїх)'));
    expect(screen.queryByLabelText('Кінець (включно)')).toBeNull();
    expect(screen.queryByLabelText('Тріал')).toBeNull();
    expect(screen.queryByLabelText('Оператори')).toBeNull();
  });
});

describe('money', () => {
  it.each([
    ['490', 49_000],
    ['490,5', 49_050],
    ['0.07', 7],
    ['1 250,50', 125_050],
    ['', 0],
    ['-1', null],
    ['1,234', null],
    ['abc', null],
    ['99999999999', null],
  ])('%j -> %j kopiykas', (text, kop) => {
    expect(parseMoney(text)).toBe(kop);
  });
});

describe('automatic status schedule', () => {
  beforeEach(() => {
    window.location.hash = '#/clients/c1';
  });
  const schedule = {
    items: [
      {
        id: 'e1',
        next: { to: 'past_due', at: '2027-01-31T22:00:00.000Z' },
        last: { at: '2026-12-09T00:05:00.000Z', from: 'active', to: 'past_due' },
      },
      { id: 'e0', next: null, last: null },
    ],
  };

  it('shows the next automatic step and that the system changed the status', async () => {
    mockApi({ ...base, 'GET /api/platform/clients/c1/access-schedule': () => json(200, schedule) });
    render(<ClientsPage />);
    const row = within(await screen.findByRole('table', { name: 'Доступи' }))
      .getByText('Активний')
      .closest('tr')!;
    await waitFor(() =>
      expect(row.textContent).toContain('Далі автоматично: Прострочений з 01.02.2027'),
    );
    expect(row.textContent).toContain('Статус змінено системою');
  });

  it('explains that a closed access is final and needs a new one', async () => {
    mockApi({ ...base, 'GET /api/platform/clients/c1/access-schedule': () => json(200, schedule) });
    render(<ClientsPage />);
    const row = within(await screen.findByRole('table', { name: 'Доступи' }))
      .getByText('Закритий')
      .closest('tr')!;
    expect(row.textContent).toContain('Закритий доступ остаточний: видайте новий');
  });

  it('still shows the card when the schedule cannot be loaded', async () => {
    mockApi(base);
    render(<ClientsPage />);
    expect(
      within(await screen.findByRole('table', { name: 'Доступи' })).getByText('Закритий'),
    ).toBeTruthy();
  });
});

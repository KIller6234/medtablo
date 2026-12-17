// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../../app/AuthProvider.js';
import { errBody, json, makeUser, mockApi } from '../../test/helpers.js';
import { ClientsPage } from './ClientsPage.js';
import { card, list, options } from './fixtures.js';

const INVITE = 'POST /api/platform/clients/c1/owner-invitation';

type Routes = Parameters<typeof mockApi>[0];
const routes = (extra: Routes = {}, withOwner = false): Routes => ({
  'GET /api/platform/auth/me': () => json(200, { user: makeUser('manager') }),
  'GET /api/platform/clients/options': () => json(200, options),
  'GET /api/platform/clients?': () => json(200, list),
  'GET /api/platform/clients/c1': () =>
    json(200, {
      ...card,
      users: withOwner
        ? [...card.users, { id: 'u9', login: 'boss', name: '', role: 'owner' }]
        : card.users,
    }),
  'GET /api/platform/clients/c1/history?page=1': () =>
    json(200, { total: 0, page: 1, pageSize: 50, items: [] }),
  ...extra,
});

beforeEach(() => {
  window.location.hash = '#/clients/c1';
});
afterEach(() => vi.unstubAllGlobals());

const openDialog = async () => {
  render(
    <AuthProvider>
      <ClientsPage />
    </AuthProvider>,
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Запросити власника' }));
  return screen.getByRole('dialog', { hidden: true });
};

describe('inviting the first owner', () => {
  it('is offered only while the clinic has no owner', async () => {
    mockApi(routes({}, true));
    render(
      <AuthProvider>
        <ClientsPage />
      </AuthProvider>,
    );
    await screen.findByRole('heading', { name: 'Користувачі' });
    expect(screen.queryByRole('button', { name: 'Запросити власника' })).toBeNull();
  });

  it('checks the address and the reason before sending anything', async () => {
    const fn = mockApi(routes({ [INVITE]: () => json(201, { delivery: 'sent' }) }));
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByLabelText('Пошта власника'), 'nope');
    await userEvent.type(within(dialog).getByLabelText('Причина'), 'новий договір');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Надіслати запрошення' }));
    expect(within(dialog).getByText('Введіть пошту у форматі name@example.org')).toBeTruthy();
    expect(fn.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('sends the address with the reason and confirms that the mail went out', async () => {
    const fn = mockApi(routes({ [INVITE]: () => json(201, { delivery: 'sent' }) }));
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByLabelText('Пошта власника'), ' Boss@Example.org ');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Надіслати запрошення' }));
    expect(within(dialog).getByRole('alert').textContent).toBe('Вкажіть причину');
    await userEvent.type(within(dialog).getByLabelText('Причина'), 'новий договір');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Надіслати запрошення' }));
    expect(await screen.findByText('Запрошення надіслано на boss@example.org.')).toBeTruthy();
    const post = fn.mock.calls.find(([, init]) => init?.method === 'POST')!;
    expect(JSON.parse(String(post[1]!.body))).toEqual({
      email: 'boss@example.org',
      reason: 'новий договір',
    });
  });

  it('shows the test-mode link only when the server returned one', async () => {
    mockApi(
      routes({
        [INVITE]: () =>
          json(201, { delivery: 'sent', devLink: 'http://x/organization/invite?token=abc' }),
      }),
    );
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByLabelText('Пошта власника'), 'boss@example.org');
    await userEvent.type(within(dialog).getByLabelText('Причина'), 'договір');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Надіслати запрошення' }));
    expect(await screen.findByText(/Тестовий режим: пошту не надіслано.*token=abc/)).toBeTruthy();
  });

  it('says so when the mail could not be sent', async () => {
    mockApi(routes({ [INVITE]: () => json(201, { delivery: 'failed' }) }));
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByLabelText('Пошта власника'), 'boss@example.org');
    await userEvent.type(within(dialog).getByLabelText('Причина'), 'договір');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Надіслати запрошення' }));
    expect(await screen.findByText(/лист надіслати не вдалося/)).toBeTruthy();
  });

  it('keeps the dialog open and shows a refusal of the server', async () => {
    mockApi(
      routes({
        [INVITE]: () =>
          json(
            409,
            errBody('owner_invitation_exists', 'Запрошення власника вже надіслано й ще діє'),
          ),
      }),
    );
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByLabelText('Пошта власника'), 'boss@example.org');
    await userEvent.type(within(dialog).getByLabelText('Причина'), 'договір');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Надіслати запрошення' }));
    expect(await within(dialog).findByText(/вже надіслано й ще діє/)).toBeTruthy();
  });
});

describe('withdrawing the owner invitation', () => {
  const REVOKE = 'DELETE /api/platform/clients/c1/owner-invitation';

  it('sends the reason and confirms', async () => {
    const fn = mockApi(routes({ [REVOKE]: () => new Response(null, { status: 204 }) }));
    render(
      <AuthProvider>
        <ClientsPage />
      </AuthProvider>,
    );
    await userEvent.click(
      await screen.findByRole('button', { name: 'Відкликати запрошення власника' }),
    );
    const dialog = screen.getByRole('dialog', { hidden: true });
    await userEvent.type(within(dialog).getByLabelText('Причина'), 'невірна адреса');
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Відкликати запрошення власника' }),
    );
    expect(await screen.findByText('Запрошення власника відкликано.')).toBeTruthy();
    const call = fn.mock.calls.find(([, init]) => init?.method === 'DELETE')!;
    expect(JSON.parse(call[1]!.body as string)).toEqual({ reason: 'невірна адреса' });
  });
});

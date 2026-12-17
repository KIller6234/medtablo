// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../../app/AuthProvider.js';
import { errBody, json, makeUser, mockApi } from '../../test/helpers.js';
import { ClientsPage } from './ClientsPage.js';
import { card, list, options } from './fixtures.js';

const CLOSE = 'POST /api/platform/clients/c1/entitlements/e1/close';
type Routes = Parameters<typeof mockApi>[0];
const routes = (role: 'owner' | 'manager', extra: Routes = {}): Routes => ({
  'GET /api/platform/auth/me': () => json(200, { user: makeUser(role) }),
  'GET /api/platform/clients/options': () => json(200, options),
  'GET /api/platform/clients?': () => json(200, list),
  'GET /api/platform/clients/c1': () => json(200, card),
  'GET /api/platform/clients/c1/history?page=1': () =>
    json(200, { total: 0, page: 1, pageSize: 50, items: [] }),
  ...extra,
});

beforeEach(() => {
  window.location.hash = '#/clients/c1';
});
afterEach(() => vi.unstubAllGlobals());

async function openDialog() {
  render(
    <AuthProvider>
      <ClientsPage />
    </AuthProvider>,
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Змінити статус' }));
  return screen.getByRole('dialog', { name: 'Змінити статус' });
}

describe('closing an access', () => {
  it('is offered to the platform owner only', async () => {
    mockApi(routes('manager'));
    const dialog = await openDialog();
    const options = within(dialog)
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(options).not.toContain('Закритий');
    expect(options).toContain('Призупинений');
  });

  it('asks for the exact name and sends nothing while it differs', async () => {
    const fetchMock = mockApi(routes('owner', { [CLOSE]: () => json(200, { ok: true }) }));
    const dialog = await openDialog();
    await userEvent.selectOptions(within(dialog).getByLabelText('Новий статус'), 'closed');
    await userEvent.type(within(dialog).getByLabelText('Причина'), 'договір розірвано');
    await userEvent.type(within(dialog).getByLabelText(/введіть назву клієнта/), 'Інша назва');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Змінити статус' }));
    const field = within(dialog).getByLabelText(/введіть назву клієнта/);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(field.getAttribute('aria-describedby')!)!.textContent).toBe(
      'Назва не збігається з назвою клієнта',
    );
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('sends the name and the reason to its own route', async () => {
    const fetchMock = mockApi(routes('owner', { [CLOSE]: () => json(200, { ok: true }) }));
    const dialog = await openDialog();
    await userEvent.selectOptions(within(dialog).getByLabelText('Новий статус'), 'closed');
    expect(dialog.textContent).toContain('перестануть показувати повітряну тривогу');
    await userEvent.type(within(dialog).getByLabelText('Причина'), 'договір розірвано');
    await userEvent.type(within(dialog).getByLabelText(/введіть назву клієнта/), card.client.name);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Змінити статус' }));
    await vi.waitFor(() =>
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true),
    );
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')!;
    expect(post[0]).toBe('/api/platform/clients/c1/entitlements/e1/close');
    expect(JSON.parse(String(post[1]!.body))).toEqual({
      confirmName: card.client.name,
      reason: 'договір розірвано',
    });
  });

  it('shows the server answer when it disagrees about the name', async () => {
    mockApi(
      routes('owner', {
        [CLOSE]: () => json(400, errBody('confirm_name_mismatch', 'raw')),
      }),
    );
    const dialog = await openDialog();
    await userEvent.selectOptions(within(dialog).getByLabelText('Новий статус'), 'closed');
    await userEvent.type(within(dialog).getByLabelText('Причина'), 'причина');
    await userEvent.type(within(dialog).getByLabelText(/введіть назву клієнта/), card.client.name);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Змінити статус' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'Назву введено неточно. Скопіюйте її з картки.',
    );
  });
});

describe('the error of the reason field', () => {
  it('is linked to the field', async () => {
    mockApi(routes('owner'));
    const dialog = await openDialog();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Змінити статус' }));
    const alert = within(dialog).getByRole('alert');
    const reason = within(dialog).getByLabelText('Причина');
    expect(reason.getAttribute('aria-invalid')).toBe('true');
    expect(reason.getAttribute('aria-describedby')).toBe(alert.id);
  });
});

// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../../app/AuthProvider.js';
import { errBody, json, makeUser, mockApi } from '../../test/helpers.js';
import { ClientsPage } from './ClientsPage.js';
import { card, list, options } from './fixtures.js';

const DELETE = 'POST /api/platform/clients/c1/delete';
/** Every access closed: the only state a client may be deleted in. */
const closed = {
  ...card,
  accesses: card.accesses.map((a) => ({ ...a, status: 'closed' as const })),
};
type Routes = Parameters<typeof mockApi>[0];
const routes = (role: 'owner' | 'manager', extra: Routes = {}): Routes => ({
  'GET /api/platform/auth/me': () => json(200, { user: makeUser(role) }),
  'GET /api/platform/clients/options': () => json(200, options),
  'GET /api/platform/clients?': () => json(200, list),
  'GET /api/platform/clients/c1': () => json(200, closed),
  'GET /api/platform/clients/c1/history?page=1': () =>
    json(200, { total: 0, page: 1, pageSize: 50, items: [] }),
  ...extra,
});

beforeEach(() => {
  window.location.hash = '#/clients/c1';
});
afterEach(() => vi.unstubAllGlobals());

const view = () =>
  render(
    <AuthProvider>
      <ClientsPage />
    </AuthProvider>,
  );
async function openDialog() {
  view();
  await userEvent.click(await screen.findByRole('button', { name: 'Видалити клієнта' }));
  return screen.getByRole('dialog', { name: 'Видалити клієнта' });
}

describe('deleting a client', () => {
  it('is not offered to a manager', async () => {
    mockApi(routes('manager'));
    view();
    await screen.findByRole('button', { name: 'Змінити ліміти' });
    expect(screen.queryByRole('button', { name: 'Видалити клієнта' })).toBeNull();
  });

  it('cannot be started while an access is not closed, and says why', async () => {
    mockApi(routes('owner', { 'GET /api/platform/clients/c1': () => json(200, card) }));
    view();
    const button = await screen.findByRole('button', { name: 'Видалити клієнта' });
    expect(button.hasAttribute('disabled')).toBe(true);
    const hint = document.getElementById(button.getAttribute('aria-describedby')!)!;
    expect(hint.textContent).toContain('Спершу закрийте доступ');
  });

  it('explains the server refusal of an access opened meanwhile', async () => {
    mockApi(routes('owner', { [DELETE]: () => json(409, errBody('access_open', 'raw')) }));
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByLabelText('Причина'), 'причина');
    await userEvent.type(within(dialog).getByLabelText(/введіть назву клієнта/), card.client.name);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Так, видалити' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain(
      'Спершу закрийте доступ',
    );
  });

  it('tells the consequences and sends nothing while the name differs', async () => {
    const fetchMock = mockApi(routes('owner'));
    const dialog = await openDialog();
    expect(dialog.textContent).toContain('відновити може лише розробник');
    await userEvent.type(within(dialog).getByLabelText('Причина'), 'причина');
    await userEvent.type(within(dialog).getByLabelText(/введіть назву клієнта/), 'Інша');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Так, видалити' }));
    const field = within(dialog).getByLabelText(/введіть назву клієнта/);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('sends the name and the reason, then shows the list with a focused message', async () => {
    const fetchMock = mockApi(routes('owner', { [DELETE]: () => json(200, { ok: true }) }));
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByLabelText('Причина'), 'договір розірвано');
    await userEvent.type(within(dialog).getByLabelText(/введіть назву клієнта/), card.client.name);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Так, видалити' }));
    const notice = await screen.findByText(`Клієнта «${card.client.name}» видалено`);
    await waitFor(() => expect(document.activeElement).toBe(notice));
    expect(window.location.hash).toBe('#/clients');
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')!;
    expect(post[0]).toBe('/api/platform/clients/c1/delete');
    expect(JSON.parse(String(post[1]!.body))).toEqual({
      confirmName: card.client.name,
      reason: 'договір розірвано',
    });
  });

  it('keeps the dialog open on a server refusal', async () => {
    mockApi(routes('owner', { [DELETE]: () => json(404, errBody('not_found', 'raw')) }));
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByLabelText('Причина'), 'причина');
    await userEvent.type(within(dialog).getByLabelText(/введіть назву клієнта/), card.client.name);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Так, видалити' }));
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(window.location.hash).toBe('#/clients/c1');
  });
});

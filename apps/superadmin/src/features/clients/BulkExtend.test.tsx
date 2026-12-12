// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../../app/AuthProvider.js';
import { errBody, json, makeUser, mockApi } from '../../test/helpers.js';
import { ClientsPage } from './ClientsPage.js';
import { list, options } from './fixtures.js';

const BULK = 'POST /api/platform/entitlements/bulk-extend';
type Routes = Parameters<typeof mockApi>[0];
const routes = (role: 'owner' | 'manager', extra: Routes = {}): Routes => ({
  'GET /api/platform/auth/me': () => json(200, { user: makeUser(role) }),
  'GET /api/platform/clients/options': () => json(200, options),
  'GET /api/platform/clients?': () => json(200, list),
  ...extra,
});
const renderPage = () =>
  render(
    <AuthProvider>
      <ClientsPage />
    </AuthProvider>,
  );
const sent = (fetchMock: ReturnType<typeof mockApi>) =>
  fetchMock.mock.calls
    .filter(([url]) => url === '/api/platform/entitlements/bulk-extend')
    .map(([, init]) => JSON.parse(String(init!.body)));

beforeEach(() => {
  window.location.hash = '#/clients';
});
afterEach(() => vi.unstubAllGlobals());

describe('bulk extension in the client list', () => {
  it('a manager has no checkboxes and no button', async () => {
    mockApi(routes('manager'));
    renderPage();
    await screen.findByRole('link', { name: 'Поліклініка № 1' });
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /Продовжити вибраним/ })).toBeNull();
  });

  it('the button does nothing until a client is chosen', async () => {
    mockApi(routes('owner'));
    renderPage();
    const button = await screen.findByRole('button', { name: /Продовжити вибраним/ });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    await userEvent.click(button);
    expect(document.querySelector('dialog')).toBeNull();
  });

  it('asks for the reason and the confirmation, sends one request, shows each result', async () => {
    const fetchMock = mockApi(
      routes('owner', {
        [BULK]: () =>
          json(200, {
            total: 1,
            ok: 0,
            skipped: 1,
            results: [{ clientId: 'c1', status: 'skipped', code: 'entitlement_closed_final' }],
          }),
      }),
    );
    renderPage();
    await userEvent.click(
      await screen.findByRole('checkbox', { name: 'Вибрати клієнта: Поліклініка № 1' }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Продовжити вибраним (1)' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Продовжити' }));
    expect(sent(fetchMock)).toHaveLength(0);
    expect(within(dialog).getByText('Додайте коментар')).toBeTruthy();
    await userEvent.type(within(dialog).getByLabelText('Коментар'), 'рахунок 7');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Продовжити' }));
    expect(sent(fetchMock)).toHaveLength(0);
    await userEvent.click(
      within(dialog).getByRole('checkbox', { name: 'Підтверджую продовження для цих клієнтів' }),
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Продовжити' }));
    await waitFor(() => expect(sent(fetchMock)).toHaveLength(1));
    expect(sent(fetchMock)[0]).toMatchObject({
      clientIds: ['c1'],
      productCode: 'medical',
      months: 1,
      reason: 'рахунок 7',
    });
    expect(await within(dialog).findByText(/Пропущено: Доступ закрито остаточно/)).toBeTruthy();
    expect(within(dialog).getByRole('rowheader', { name: 'Поліклініка № 1' })).toBeTruthy();
    expect(within(dialog).getByText(/Продовжено: 0, пропущено: 1/)).toBeTruthy();
  });

  it('shows the error of a refused request and keeps the dialog', async () => {
    mockApi(
      routes('owner', {
        [BULK]: () => json(429, errBody('too_many_requests', 'Забагато запитів')),
      }),
    );
    renderPage();
    await userEvent.click(
      await screen.findByRole('checkbox', { name: 'Вибрати клієнта: Поліклініка № 1' }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Продовжити вибраним (1)' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('Коментар'), 'x');
    await userEvent.click(within(dialog).getByRole('checkbox', { name: /Підтверджую/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Продовжити' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('Забагато запитів');
  });

  async function fill(reason: string) {
    await userEvent.click(
      await screen.findByRole('checkbox', { name: 'Вибрати клієнта: Поліклініка № 1' }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Продовжити вибраним (1)' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('Коментар'), reason);
    await userEvent.click(within(dialog).getByRole('checkbox', { name: /Підтверджую/ }));
    return dialog;
  }

  it('warns that the access becomes active without a payment check', async () => {
    mockApi(routes('owner'));
    renderPage();
    const dialog = await fill('x');
    expect(within(dialog).getByText(/стане активним без перевірки оплати/)).toBeTruthy();
  });

  it('while the request is on its way Escape and Cancel do nothing', async () => {
    let release: (r: Response) => void = () => undefined;
    mockApi(
      routes('owner', {
        [BULK]: () => new Promise<Response>((resolve) => (release = resolve)),
      }),
    );
    renderPage();
    const dialog = await fill('x');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Продовжити' }));
    await within(dialog).findByRole('button', { name: 'Продовжуємо…' });
    const cancel = new Event('cancel', { cancelable: true });
    fireEvent(dialog, cancel);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Скасувати' }));
    expect(screen.queryByRole('dialog')).not.toBeNull();
    release(
      json(200, {
        total: 1,
        ok: 1,
        skipped: 0,
        results: [{ clientId: 'c1', status: 'ok', endsOn: '2027-01-01' }],
      }),
    );
    expect(await within(dialog).findByText(/Продовжено до/)).toBeTruthy();
  });

  it('a retry of the same form keeps the request id, a changed form gets a new one', async () => {
    const fetchMock = mockApi(
      routes('owner', { [BULK]: () => json(500, errBody('internal', 'Збій сервера')) }),
    );
    renderPage();
    const dialog = await fill('x');
    const send = () => userEvent.click(within(dialog).getByRole('button', { name: 'Продовжити' }));
    await send();
    await within(dialog).findByRole('alert');
    await send();
    await waitFor(() => expect(sent(fetchMock)).toHaveLength(2));
    await userEvent.type(within(dialog).getByLabelText('Коментар'), ' ще');
    await send();
    await waitFor(() => expect(sent(fetchMock)).toHaveLength(3));
    const ids = sent(fetchMock).map((b) => b.requestId);
    expect(ids[0]).toBe(ids[1]);
    expect(ids[2]).not.toBe(ids[0]);
  });
  describe('trial (R1.1)', () => {
    it('has the unchecked box "Включити trial" and sends includeTrial=false by default', async () => {
      const fetchMock = mockApi(
        routes('owner', {
          [BULK]: () =>
            json(200, {
              total: 1,
              ok: 0,
              skipped: 1,
              results: [{ clientId: 'c1', status: 'skipped', code: 'trial_skipped' }],
            }),
        }),
      );
      renderPage();
      const dialog = await fill('x');
      const box = within(dialog).getByRole('checkbox', { name: 'Включити trial' });
      expect((box as HTMLInputElement).checked).toBe(false);
      await userEvent.click(within(dialog).getByRole('button', { name: 'Продовжити' }));
      await waitFor(() => expect(sent(fetchMock)).toHaveLength(1));
      expect(sent(fetchMock)[0]).toMatchObject({ includeTrial: false });
      expect(
        await within(dialog).findByText(/Пропущено: Тріал пропущено: поставте «Включити trial»/),
      ).toBeTruthy();
    });

    it('sends includeTrial=true when ticked, and that is a different request than before', async () => {
      const fetchMock = mockApi(
        routes('owner', { [BULK]: () => json(500, errBody('internal', 'Збій сервера')) }),
      );
      renderPage();
      const dialog = await fill('x');
      const send = () =>
        userEvent.click(within(dialog).getByRole('button', { name: 'Продовжити' }));
      await send();
      await within(dialog).findByRole('alert');
      await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Включити trial' }));
      await send();
      await waitFor(() => expect(sent(fetchMock)).toHaveLength(2));
      const [first, second] = sent(fetchMock);
      expect(first.includeTrial).toBe(false);
      expect(second.includeTrial).toBe(true);
      expect(second.requestId).not.toBe(first.requestId);
    });
  });
});

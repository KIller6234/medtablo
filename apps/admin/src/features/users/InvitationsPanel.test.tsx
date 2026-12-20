// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../../app/AuthProvider.js';
import { errBody, json, makeUser, mockApi } from '../../test/helpers.js';
import { InvitationsPanel } from './InvitationsPanel.js';

afterEach(() => vi.unstubAllGlobals());

const row = (id: string, email: string, status: string, role = 'editor') => ({
  id,
  email,
  role,
  status,
  expiresAt: '2026-12-16T10:00:00.000Z',
  createdAt: '2026-12-09T10:00:00.000Z',
});
const items = [
  row('i1', 'olena@example.org', 'active'),
  row('i2', 'petro@example.org', 'used', 'viewer'),
  row('i3', 'old@example.org', 'expired'),
];

function open(routes: Parameters<typeof mockApi>[0], impersonation: unknown = null) {
  const fn = mockApi({
    'GET /api/auth/me': () => json(200, { user: makeUser('owner'), impersonation }),
    'GET /api/invitations': () => json(200, { items }),
    'GET /api/branches': () => json(200, { items: [] }),
    ...routes,
  });
  render(
    <AuthProvider>
      <InvitationsPanel />
    </AuthProvider>,
  );
  return fn;
}
const issued = (delivery: 'sent' | 'failed', devLink?: string) =>
  json(201, {
    invitation: row('i9', 'new@example.org', 'active'),
    delivery,
    ...(devLink ? { devLink } : {}),
  });

describe('InvitationsPanel', () => {
  it('lists invitations with their state and offers to revoke only the open ones', async () => {
    open({});
    const table = await screen.findByRole('table', { name: 'Запрошення до закладу' });
    expect(within(table).getByText('Очікує')).toBeTruthy();
    expect(within(table).getByText('Прийнято')).toBeTruthy();
    expect(within(table).getByText('Прострочено')).toBeTruthy();
    expect(within(table).getAllByRole('button', { name: /^Відкликати/ })).toHaveLength(1);
  });

  it('invites by e-mail and tells the person it was sent', async () => {
    const fn = open({ 'POST /api/invitations': () => issued('sent') });
    await userEvent.click(await screen.findByRole('button', { name: 'Запросити за поштою' }));
    const email = screen.getByLabelText('Пошта');
    expect(document.activeElement).toBe(email);
    await userEvent.type(email, 'new@example.org');
    await userEvent.selectOptions(screen.getByLabelText('Роль'), 'viewer');
    await userEvent.click(screen.getByRole('button', { name: 'Запросити' }));
    expect(await screen.findAllByText('Запрошення надіслано на new@example.org.')).not.toHaveLength(
      0,
    );
    const post = fn.mock.calls.find(
      ([, init]) => (init as RequestInit | undefined)?.method === 'POST',
    )!;
    expect(JSON.parse((post[1] as RequestInit).body as string)).toEqual({
      email: 'new@example.org',
      role: 'viewer',
    });
  });

  it('shows the development link only when the server gave one', async () => {
    open({
      'POST /api/invitations': () =>
        issued('sent', 'http://localhost:5173/organization/invite?token=abc'),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Запросити за поштою' }));
    await userEvent.type(screen.getByLabelText('Пошта'), 'new@example.org');
    await userEvent.click(screen.getByRole('button', { name: 'Запросити' }));
    expect(
      await screen.findByText('http://localhost:5173/organization/invite?token=abc'),
    ).toBeTruthy();
  });

  it('warns when the mail could not be sent', async () => {
    open({ 'POST /api/invitations': () => issued('failed') });
    await userEvent.click(await screen.findByRole('button', { name: 'Запросити за поштою' }));
    await userEvent.type(screen.getByLabelText('Пошта'), 'new@example.org');
    await userEvent.click(screen.getByRole('button', { name: 'Запросити' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('лист поки не надіслано');
  });

  it('checks the address and shows the server refusals in the dialog', async () => {
    const fn = open({
      'POST /api/invitations': () => json(409, errBody('invitation_exists', 'x')),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Запросити за поштою' }));
    await userEvent.type(screen.getByLabelText('Пошта'), 'nope');
    await userEvent.click(screen.getByRole('button', { name: 'Запросити' }));
    expect((await screen.findByRole('alert')).textContent).toContain('name@example.org');
    expect(
      fn.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'POST'),
    ).toBe(false);
    await userEvent.clear(screen.getByLabelText('Пошта'));
    await userEvent.type(screen.getByLabelText('Пошта'), 'olena@example.org');
    await userEvent.click(screen.getByRole('button', { name: 'Запросити' }));
    expect((await screen.findByRole('alert')).textContent).toContain('вже запрошено');
  });

  it('revokes after a confirmation', async () => {
    const fn = open({ 'DELETE /api/invitations/i1': () => new Response(null, { status: 204 }) });
    await userEvent.click(
      await screen.findByRole('button', { name: 'Відкликати: olena@example.org' }),
    );
    expect(screen.getByRole('alertdialog').textContent).toContain(
      'Відкликати запрошення для olena@example.org?',
    );
    await userEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Відкликати' }),
    );
    await vi.waitFor(() =>
      expect(
        fn.mock.calls.some(
          ([url, init]) =>
            url === '/api/invitations/i1' && (init as RequestInit).method === 'DELETE',
        ),
      ).toBe(true),
    );
  });

  it('is closed in a support session and says why', async () => {
    open({}, { organizationName: 'К', by: 'o@p.example', expiresAt: '2099-01-01T00:00:00.000Z' });
    const add = await screen.findByRole('button', { name: 'Запросити за поштою' });
    await screen.findByText('У режимі підтримки запрошення недоступні.');
    expect(add.getAttribute('aria-disabled')).toBe('true');
    await userEvent.click(add);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(
      screen
        .getByRole('button', { name: 'Відкликати: olena@example.org' })
        .getAttribute('aria-disabled'),
    ).toBe('true');
  });
});

// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../../app/AuthProvider.js';
import { json, makeUser, mockApi } from '../../test/helpers.js';
import { UsersPanel } from './UsersPanel.js';

afterEach(() => vi.unstubAllGlobals());

const users = [
  { ...makeUser('owner'), locked: false, createdAt: '2026-01-01T00:00:00.000Z' },
  {
    ...makeUser('admin', { id: 'a2', login: 'second' }),
    locked: false,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    ...makeUser('editor', { id: 'e1', login: 'ed' }),
    locked: false,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
];

function open(impersonation: unknown) {
  mockApi({
    'GET /api/auth/me': () => json(200, { user: makeUser('owner'), impersonation }),
    'GET /api/users': () => json(200, { items: users }),
  });
  render(
    <AuthProvider>
      <UsersPanel selfId="id-owner" />
    </AuthProvider>,
  );
}

describe('users in a support session', () => {
  it('disables every change of users and says why', async () => {
    open({ organizationName: 'К', by: 'o@p.example', expiresAt: '2099-01-01T00:00:00.000Z' });
    await screen.findByText('second');
    // Let the session arrive too.
    await screen.findByText('У режимі підтримки зміни користувачів недоступні.');
    for (const name of [
      'Додати користувача',
      'Передати власність: second',
      'Задати пароль: second',
      'Видалити: second',
      'Задати пароль: ed',
      'Видалити: ed',
    ]) {
      const b = screen.getByRole('button', { name }) as HTMLButtonElement;
      expect(b.getAttribute('aria-disabled'), name).toBe('true');
      expect(document.getElementById(b.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
        'У режимі підтримки зміни користувачів недоступні.',
      );
    }
    expect((screen.getByLabelText('Роль: ed') as HTMLSelectElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Видалити: ed' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('leaves them enabled in an ordinary session', async () => {
    open(null);
    await screen.findByText('second');
    expect(
      (screen.getByRole('button', { name: 'Видалити: ed' }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(screen.queryByText('У режимі підтримки зміни користувачів недоступні.')).toBeNull();
  });
});

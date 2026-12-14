// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errBody, json, mockApi } from '../../test/helpers.js';
import { ResetPasswordPage } from './ResetPasswordPage.js';

const TOKEN = 'R'.repeat(43);
const PASSWORD = 'Another-Long-Passw0rd';

function open(token: string | null = TOKEN) {
  window.history.replaceState(
    null,
    '',
    `/organization/reset-password${token ? `#token=${token}` : ''}`,
  );
  return render(<ResetPasswordPage home="/organization/" />);
}
const fill = async (password = PASSWORD, repeat = PASSWORD) => {
  await userEvent.type(screen.getByLabelText('Пароль'), password);
  await userEvent.type(screen.getByLabelText('Пароль ще раз'), repeat);
  await userEvent.click(screen.getByRole('button', { name: 'Зберегти пароль' }));
};

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('ResetPasswordPage', () => {
  it('removes the token from the address and sends it with the new password', async () => {
    const fn = mockApi({
      'POST /api/auth/password-reset/confirm': () => new Response(null, { status: 204 }),
    });
    open();
    expect(window.location.search).toBe('');
    expect(document.activeElement).toBe(screen.getByLabelText('Пароль'));
    await fill();
    expect((await screen.findByRole('status')).textContent).toBe(
      'Пароль змінено. Тепер можна увійти з новим паролем.',
    );
    expect(JSON.parse((fn.mock.calls[0]![1] as RequestInit).body as string)).toEqual({
      token: TOKEN,
      password: PASSWORD,
    });
  });

  it('checks the password before sending', async () => {
    const fn = mockApi({});
    open();
    await fill('short', 'short');
    expect((await screen.findByRole('alert')).textContent).toBe('Пароль: щонайменше 10 символів.');
    await userEvent.clear(screen.getByLabelText('Пароль'));
    await userEvent.type(screen.getByLabelText('Пароль'), PASSWORD);
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти пароль' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Паролі не збігаються');
    expect(fn).not.toHaveBeenCalled();
  });

  it('explains an expired or used link', async () => {
    mockApi({
      'POST /api/auth/password-reset/confirm': () => json(400, errBody('invalid_reset_link', 'x')),
    });
    open();
    await fill();
    expect(await screen.findByRole('heading', { name: 'Посилання недійсне' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Перейти до входу' })).toBeTruthy();
  });

  it('shows a network failure and keeps the form', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('offline'))),
    );
    open();
    await fill();
    expect((await screen.findByRole('alert')).textContent).toBe('Немає зв’язку з сервером');
  });

  it('without a token it is an invalid link', () => {
    open(null);
    expect(screen.getByRole('heading', { name: 'Посилання недійсне' })).toBeTruthy();
  });
});

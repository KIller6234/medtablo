// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../../app/AuthProvider.js';
import { errBody, json, mockApi } from '../../test/helpers.js';
import { LoginPage } from '../login/LoginPage.js';

afterEach(() => vi.unstubAllGlobals());

function open(request: () => Response) {
  const fn = mockApi({
    'GET /api/auth/me': () => json(401, errBody('unauthorized', 'x')),
    'POST /api/auth/password-reset/request': request,
  });
  render(
    <AuthProvider>
      <LoginPage />
    </AuthProvider>,
  );
  return fn;
}
const openForm = async () => {
  await userEvent.click(await screen.findByRole('button', { name: 'Забули пароль?' }));
  return screen.findByLabelText('Логін або пошта');
};

describe('forgot password', () => {
  it('opens from the sign-in page with focus in the field, and goes back', async () => {
    open(() => json(202, { ok: true }));
    const field = await openForm();
    expect(document.activeElement).toBe(field);
    await userEvent.click(screen.getByRole('button', { name: 'Повернутися до входу' }));
    expect(await screen.findByRole('button', { name: 'Увійти' })).toBeTruthy();
  });

  it('sends the identifier and shows the neutral answer', async () => {
    const fn = open(() => json(202, { ok: true }));
    await userEvent.type(await openForm(), 'olena');
    await userEvent.click(screen.getByRole('button', { name: 'Надіслати посилання' }));
    const status = await screen.findByRole('status');
    expect(status.textContent).toContain('Якщо такий обліковий запис існує');
    const call = fn.mock.calls.find(([url]) => String(url).includes('password-reset'))!;
    expect(JSON.parse((call[1] as RequestInit).body as string)).toEqual({ identifier: 'olena' });
  });

  it('needs something typed', async () => {
    open(() => json(202, { ok: true }));
    await openForm();
    await userEvent.click(screen.getByRole('button', { name: 'Надіслати посилання' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Введіть логін або пошту');
  });

  it('says so on a rate limit and keeps the form', async () => {
    open(() => json(429, errBody('too_many_requests', 'x')));
    await userEvent.type(await openForm(), 'olena');
    await userEvent.click(screen.getByRole('button', { name: 'Надіслати посилання' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Забагато запитів');
    expect(screen.getByLabelText('Логін або пошта')).toBeTruthy();
  });
});

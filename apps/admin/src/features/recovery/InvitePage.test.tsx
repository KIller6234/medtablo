// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errBody, json, mockApi } from '../../test/helpers.js';
import { InvitePage } from './InvitePage.js';

const TOKEN = 'T'.repeat(43);
const PASSWORD = 'Another-Long-Passw0rd';

function open(token: string | null = TOKEN, how: 'query' | 'fragment' = 'fragment') {
  const mark = how === 'fragment' ? '#' : '?';
  window.history.replaceState(
    null,
    '',
    `/organization/invite${token ? `${mark}token=${token}` : ''}`,
  );
  return render(<InvitePage home="/organization/" />);
}
const fill = async (over: { login?: string; password?: string; repeat?: string } = {}) => {
  await userEvent.type(screen.getByLabelText('Логін'), over.login ?? 'olena');
  await userEvent.type(screen.getByLabelText('Ім’я (необов’язково)'), 'Олена');
  await userEvent.type(screen.getByLabelText('Пароль'), over.password ?? PASSWORD);
  await userEvent.type(screen.getByLabelText('Пароль ще раз'), over.repeat ?? PASSWORD);
  await userEvent.click(screen.getByRole('button', { name: 'Створити обліковий запис' }));
};

beforeEach(() =>
  document.head.querySelectorAll('meta[name="referrer"]').forEach((m) => m.remove()),
);
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('InvitePage', () => {
  it('does not accept a token in the query string any more', () => {
    open(TOKEN, 'query');
    expect(screen.queryByLabelText('Логін')).toBeNull();
  });

  it('reads the token from the URL fragment and clears it from the address', () => {
    open(TOKEN, 'fragment');
    expect(window.location.hash).toBe('');
    expect(screen.getByLabelText('Логін')).toBeTruthy();
  });

  it('removes the token from the address and asks for no Referer', () => {
    open();
    expect(window.location.search).toBe('');
    expect(window.location.pathname).toBe('/organization/invite');
    expect(document.head.querySelector('meta[name="referrer"]')?.getAttribute('content')).toBe(
      'no-referrer',
    );
  });

  it('has labelled fields and sends the token, login, name and password once', async () => {
    const fn = mockApi({ 'POST /api/auth/invitations/accept': () => json(201, { ok: true }) });
    open();
    expect(screen.getByLabelText('Логін').getAttribute('autocomplete')).toBe('username');
    expect(screen.getByLabelText('Пароль').getAttribute('autocomplete')).toBe('new-password');
    await fill();
    expect(await screen.findByRole('status')).toHaveProperty(
      'textContent',
      'Обліковий запис створено. Тепер можна увійти.',
    );
    expect(fn).toHaveBeenCalledTimes(1);
    const init = fn.mock.calls[0]![1] as RequestInit;
    expect(JSON.parse(init.body as string)).toEqual({
      token: TOKEN,
      login: 'olena',
      name: 'Олена',
      password: PASSWORD,
    });
    expect(screen.getByRole('link', { name: 'Перейти до входу' }).getAttribute('href')).toBe(
      '/organization/',
    );
  });

  it('checks the fields before sending and says what is wrong', async () => {
    const fn = mockApi({});
    open();
    await fill({ login: 'x', password: 'short', repeat: 'short' });
    expect((await screen.findByRole('alert')).textContent).toContain('Від 3 до 64 знаків');
    expect(screen.getByLabelText('Логін').getAttribute('aria-invalid')).toBe('true');
    expect(fn).not.toHaveBeenCalled();
  });

  it('refuses mismatching passwords', async () => {
    mockApi({});
    open();
    await fill({ repeat: `${PASSWORD}x` });
    expect((await screen.findByRole('alert')).textContent).toBe('Паролі не збігаються');
    expect(screen.getByLabelText('Пароль').getAttribute('aria-invalid')).toBe('true');
  });

  it.each([
    ['login_taken', 409, 'Такий логін уже зайнятий, оберіть інший.'],
    ['limit_reached', 409, 'Досягнуто ліміту користувачів закладу. Зверніться до адміністратора.'],
    ['too_many_requests', 429, 'Забагато запитів. Зачекайте хвилину й спробуйте ще раз.'],
  ])('shows %s as a message and keeps the form', async (code, status, text) => {
    mockApi({ 'POST /api/auth/invitations/accept': () => json(status, errBody(code, 'server')) });
    open();
    await fill();
    expect((await screen.findByRole('alert')).textContent).toBe(text);
    expect(screen.getByLabelText('Логін')).toBeTruthy();
  });

  it('turns an invalid link into a plain explanation with a way back', async () => {
    mockApi({
      'POST /api/auth/invitations/accept': () => json(400, errBody('invalid_invitation', 'x')),
    });
    open();
    await fill();
    const title = await screen.findByRole('heading', { name: 'Запрошення недійсне' });
    await waitFor(() => expect(document.activeElement).toBe(title));
    expect(screen.queryByLabelText('Логін')).toBeNull();
    expect(screen.getByRole('link', { name: 'Перейти до входу' })).toBeTruthy();
  });

  it('without a token there is nothing to fill in', () => {
    open(null);
    expect(screen.getByRole('heading', { name: 'Запрошення недійсне' })).toBeTruthy();
    expect(screen.queryByLabelText('Логін')).toBeNull();
  });
});

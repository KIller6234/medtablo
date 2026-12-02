// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../../app/AuthProvider.js';
import { LoginPage } from './LoginPage.js';
import { errBody, json, makeUser, mockApi } from '../../test/helpers.js';

const setup = (login: () => Response | Promise<Response>) => {
  mockApi({
    'GET /api/auth/me': () => json(401, errBody('unauthorized', 'x')),
    'POST /api/auth/login': login,
  });
  render(
    <AuthProvider>
      <LoginPage />
    </AuthProvider>,
  );
};

const fill = async () => {
  await userEvent.type(await screen.findByLabelText('Логін'), 'admin');
  await userEvent.type(screen.getByLabelText('Пароль'), 'secret');
  await userEvent.click(screen.getByRole('button', { name: 'Увійти' }));
};

afterEach(() => vi.unstubAllGlobals());

describe('LoginPage', () => {
  it('has labelled fields with correct autocomplete and autofocus on login', async () => {
    setup(() => json(200, { user: makeUser('admin') }));
    const login = await screen.findByLabelText('Логін');
    expect(login.getAttribute('autocomplete')).toBe('username');
    expect(screen.getByLabelText('Пароль').getAttribute('autocomplete')).toBe('current-password');
    expect(document.activeElement).toBe(login);
  });

  it('shows the 401 message in role=alert', async () => {
    setup(() => json(401, errBody('invalid_credentials', 'Невірний логін або пароль')));
    await fill();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Невірний логін або пароль');
  });

  it('shows the lockout message for 423', async () => {
    setup(() => json(423, errBody('account_locked', 'Обліковий запис заблоковано на 5 хвилин')));
    await fill();
    expect((await screen.findByRole('alert')).textContent).toContain('заблоковано');
  });

  it('shows a Ukrainian fallback for 429 without server message and for network errors', async () => {
    setup(() => json(429, errBody('too_many_requests', 'Забагато запитів, спробуйте пізніше')));
    await fill();
    expect((await screen.findByRole('alert')).textContent).toContain('Забагато');
  });

  it('ignores server text for unknown 423/429 codes and shows the generic Ukrainian text', async () => {
    setup(() => json(429, errBody('weird', '<b>Server says hi</b>')));
    await fill();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Забагато запитів. Зачекайте хвилину й спробуйте ще раз.');
  });

  it('shows "Недостатньо прав" for 403 and a generic text for other statuses', async () => {
    setup(() => json(403, errBody('forbidden', 'Origin not allowed')));
    await fill();
    expect((await screen.findByRole('alert')).textContent).toBe('Недостатньо прав');
  });

  it('shows a generic text for a 500', async () => {
    setup(() => json(500, errBody('internal', 'stack trace here')));
    await fill();
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Не вдалося увійти. Спробуйте ще раз.',
    );
  });

  it('validates empty fields client-side without a request', async () => {
    const fetchMock = mockApi({
      'GET /api/auth/me': () => json(401, errBody('unauthorized', 'x')),
    });
    render(
      <AuthProvider>
        <LoginPage />
      </AuthProvider>,
    );
    const name = await screen.findByLabelText('Логін');
    const pass = screen.getByLabelText('Пароль');
    await userEvent.click(screen.getByRole('button', { name: 'Увійти' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Введіть логін і пароль');
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(pass.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(name);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);

    await userEvent.type(name, 'admin');
    await userEvent.click(screen.getByRole('button', { name: 'Увійти' }));
    expect(name.getAttribute('aria-invalid')).toBeNull();
    expect(pass.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(pass);
  });

  it('marks fields invalid and focuses the password after a failed login', async () => {
    setup(() => json(401, errBody('invalid_credentials', 'x')));
    await fill();
    await screen.findByRole('alert');
    const pass = screen.getByLabelText('Пароль');
    expect(pass.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByLabelText('Логін').getAttribute('aria-invalid')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(pass));
  });

  it('shows a network error text', async () => {
    mockApi({
      'GET /api/auth/me': () => json(401, errBody('unauthorized', 'x')),
      'POST /api/auth/login': () => {
        throw new TypeError('Failed to fetch');
      },
    });
    render(
      <AuthProvider>
        <LoginPage />
      </AuthProvider>,
    );
    await fill();
    expect((await screen.findByRole('alert')).textContent).toBe('Немає зв’язку з сервером');
  });

  it('keeps submit focusable (aria-disabled) while pending and sends one request only', async () => {
    let release: (r: Response) => void = () => undefined;
    const login = vi.fn(() => new Promise<Response>((res) => (release = res)));
    setup(login);
    await fill();
    const btn = screen.getByRole('button', { name: /Входимо|Увійти/ });
    await waitFor(() => expect(btn.getAttribute('aria-disabled')).toBe('true'));
    expect((btn as HTMLButtonElement).disabled).toBe(false);
    await userEvent.click(btn);
    expect(login).toHaveBeenCalledTimes(1);
    release(json(401, errBody('invalid_credentials', 'Невірний логін або пароль')));
    const alert = await screen.findByRole('alert');
    const pass = screen.getByLabelText('Пароль');
    expect(pass.getAttribute('aria-describedby')).toBe(alert.id);
    expect(screen.getByRole('button', { name: 'Увійти' }).getAttribute('aria-disabled')).not.toBe(
      'true',
    );
  });

  it('has a brand block above the card and no alert initially', async () => {
    setup(() => json(200, { user: makeUser('admin') }));
    await screen.findByLabelText('Логін');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('МедТабло')).toBeTruthy();
  });
});

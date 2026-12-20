// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.js';
import { errBody, json, mockApi } from '../../test/helpers.js';

const TOKEN = 'T'.repeat(43);
const EMAIL = 'boss@example.org';
const PASSWORD = 'a long enough password';
const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const started = {
  secret,
  uri: `otpauth://totp/MedTablo%20Platform:${EMAIL}?secret=${secret}&issuer=MedTablo%20Platform`,
  state: 'sealed-state',
};

const open = (hash = `#token=${TOKEN}`) => window.history.pushState({}, '', `/setup${hash}`);
const link = () => ({ 'GET /api/platform/auth/setup': () => json(200, { email: EMAIL }) });

beforeEach(() => {
  document.title = '';
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.pushState({}, '', '/');
});

async function toCodeStep(extra: Parameters<typeof mockApi>[0] = {}) {
  const fetchMock = mockApi({
    ...link(),
    'POST /api/platform/auth/setup/start': () => json(200, started),
    ...extra,
  });
  render(<App />);
  await userEvent.type(await screen.findByLabelText('Пароль'), PASSWORD);
  await userEvent.type(screen.getByLabelText('Повторіть пароль'), PASSWORD);
  await userEvent.click(screen.getByRole('button', { name: 'Далі' }));
  await screen.findByLabelText('Код із застосунку');
  return fetchMock;
}

describe('the setup page', () => {
  it('takes the token out of the address bar at once and sends it in a header, never in a URL', async () => {
    open();
    const fetchMock = mockApi(link());
    render(<App />);
    expect(await screen.findByText(EMAIL)).toBeTruthy();
    expect(window.location.hash).toBe('');
    expect(window.location.search).toBe('');
    expect(window.location.pathname).toBe('/setup');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/platform/auth/setup');
    expect(new Headers((init as RequestInit).headers).get('X-Setup-Token')).toBe(TOKEN);
    await waitFor(() =>
      expect(document.title).toBe('Налаштування доступу — МедТабло суперадмінка'),
    );
    // No session probe: the page works without one.
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/auth/me'))).toBe(false);
  });

  it('a trailing slash in the address is still the setup page', async () => {
    window.history.pushState({}, '', `/setup/#token=${TOKEN}`);
    mockApi(link());
    render(<App />);
    expect(await screen.findByText(EMAIL)).toBeTruthy();
  });

  it('says the link is invalid, with no email, when the server refuses it', async () => {
    open();
    mockApi({
      'GET /api/platform/auth/setup': () => json(400, errBody('invalid_setup_link', 'x')),
    });
    render(<App />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/недійсне/);
    expect(screen.queryByLabelText('Пароль')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
  });

  it('without a token it does not even ask the server', async () => {
    open('');
    const fetchMock = mockApi({});
    render(<App />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/недійсне/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('checks the password in the page before asking the server', async () => {
    open();
    const fetchMock = mockApi(link());
    render(<App />);
    const password = await screen.findByLabelText('Пароль');
    await userEvent.type(password, 'short');
    await userEvent.type(screen.getByLabelText('Повторіть пароль'), 'short');
    await userEvent.click(screen.getByRole('button', { name: 'Далі' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/12 символів/);
    expect(document.activeElement).toBe(password);
    expect(password.getAttribute('aria-invalid')).toBe('true');

    await userEvent.clear(password);
    await userEvent.type(password, PASSWORD);
    await userEvent.click(screen.getByRole('button', { name: 'Далі' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Паролі не збігаються');
    expect(document.activeElement).toBe(screen.getByLabelText('Повторіть пароль'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('shows the server refusal of a password and stays on the step', async () => {
    open();
    mockApi({
      ...link(),
      'POST /api/platform/auth/setup/start': () =>
        json(400, errBody('weak_password', 'Пароль не має збігатися з email')),
    });
    render(<App />);
    await userEvent.type(await screen.findByLabelText('Пароль'), PASSWORD);
    await userEvent.type(screen.getByLabelText('Повторіть пароль'), PASSWORD);
    await userEvent.click(screen.getByRole('button', { name: 'Далі' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Пароль не має збігатися з email');
    expect(document.activeElement).toBe(screen.getByLabelText('Пароль'));
  });

  it('goes through both steps: QR and key, a wrong code, then the right one', async () => {
    open();
    let attempt = 0;
    const fetchMock = await toCodeStep({
      'POST /api/platform/auth/setup/complete': () =>
        ++attempt === 1 ? json(400, errBody('invalid_code', 'x')) : json(200, { ok: true }),
    });
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
    expect(screen.getByRole('img', { name: 'QR-код для застосунку-автентифікатора' })).toBeTruthy();
    // A named text needs a role: the key is a group, not a bare paragraph with a label.
    const key = screen.getByRole('group', { name: 'Ключ для ручного введення' });
    expect(key.textContent).toBe(secret.replace(/(.{4})(?=.)/g, '$1 '));
    // The password is gone from the page once the next step is shown.
    expect(document.body.innerHTML).not.toContain(PASSWORD);

    const code = screen.getByLabelText('Код із застосунку');
    await userEvent.type(code, '12');
    await userEvent.click(screen.getByRole('button', { name: 'Підтвердити й активувати' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Код складається з 6 цифр');

    await userEvent.clear(code);
    await userEvent.type(code, '123 456{Enter}');
    expect((await screen.findByRole('alert')).textContent).toMatch(/Невірний код/);
    await waitFor(() => expect(document.activeElement).toBe(code));
    expect((code as HTMLInputElement).value).toBe('');

    await userEvent.type(code, '654321{Enter}');
    expect(document.activeElement).toBe(
      await screen.findByRole('heading', { name: 'Доступ активовано' }),
    );
    expect(screen.getByRole('link', { name: 'Перейти до входу' }).getAttribute('href')).toBe('/');
    const complete = fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/setup/complete'));
    expect(JSON.parse(String((complete[1]![1] as RequestInit).body))).toEqual({
      token: TOKEN,
      state: 'sealed-state',
      code: '654321',
    });
  });

  it('a spent link after the wrong codes ends the flow with a clear message', async () => {
    open();
    await toCodeStep({
      'POST /api/platform/auth/setup/complete': () =>
        json(400, errBody('setup_attempts_exceeded', 'x')),
    });
    await userEvent.type(screen.getByLabelText('Код із застосунку'), '111111{Enter}');
    expect((await screen.findByRole('alert')).textContent).toMatch(/Забагато невірних кодів/);
    expect(screen.queryByLabelText('Код із застосунку')).toBeNull();
  });

  it('keeps long text inside the card (wraps an unbroken address)', async () => {
    open();
    const long = `${'x'.repeat(120)}@example.org`;
    mockApi({ 'GET /api/platform/auth/setup': () => json(200, { email: long }) });
    render(<App />);
    expect(await screen.findByText(long)).toBeTruthy();
  });
});

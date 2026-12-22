// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../../app/AuthProvider.js';
import { errBody, json, makeUser, mockApi } from '../../test/helpers.js';
import { LoginPage } from './LoginPage.js';

const SLUG = 'likarnia-3';
const LOGO = `/api/player/logo/${'a'.repeat(64)}-${'b'.repeat(32)}`;
const NOTHING = { name: null, logoUrl: null, color: null, footer: null };

beforeEach(() => vi.stubEnv('BASE_URL', '/organization/'));

function setup(branding: () => Response, path = `/organization/${SLUG}`) {
  window.history.replaceState(null, '', path);
  const fetch = mockApi({
    'GET /api/auth/me': () => json(401, errBody('unauthorized', 'x')),
    [`GET /api/public/branding/${SLUG}`]: branding,
    'POST /api/auth/login': () => json(200, { user: makeUser('admin') }),
  });
  render(
    <AuthProvider>
      <LoginPage />
    </AuthProvider>,
  );
  return fetch;
}

const signIn = async () => {
  await userEvent.type(screen.getByLabelText('Логін'), 'admin');
  await userEvent.type(screen.getByLabelText('Пароль'), 'secret');
  await userEvent.click(screen.getByRole('button', { name: 'Увійти' }));
};
const sentBody = (fetch: ReturnType<typeof setup>) =>
  JSON.parse(
    String(fetch.mock.calls.find(([url]) => url === '/api/auth/login')?.[1]?.body),
  ) as Record<string, string>;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  window.history.replaceState(null, '', '/');
});

describe('branded sign-in page', () => {
  it('shows the name, the logo and the colour, and signs in to that clinic', async () => {
    const fetch = setup(() => json(200, { name: 'Лікарня № 3', logoUrl: LOGO, color: '#facc15' }));
    expect(await screen.findByText('Лікарня № 3')).toBeTruthy();
    expect(document.querySelector('img')?.getAttribute('src')).toBe(LOGO);
    const button = screen.getByRole('button', { name: 'Увійти' });
    expect(button.style.background).toBe('rgb(250, 204, 21)');
    expect(button.style.color).toBe('rgb(0, 0, 0)');
    await waitFor(() => expect(document.title).toBe('Вхід — Лікарня № 3'));
    await signIn();
    expect(sentBody(fetch)).toEqual({ login: 'admin', password: 'secret', clinic: SLUG });
  });

  it('shows the footer of the clinic as plain text (markup stays text), and none on the ordinary page', async () => {
    setup(() =>
      json(200, { name: 'Лікарня', logoUrl: null, color: null, footer: '<b>Тел.</b> 044 000' }),
    );
    const footer = await screen.findByText('<b>Тел.</b> 044 000');
    expect(footer.querySelector('b')).toBeNull();
    expect(footer.closest('a')).toBeNull();
  });

  it('an unknown address is the ordinary sign-in page', async () => {
    const fetch = setup(() => json(200, NOTHING));
    await waitFor(() => expect(fetch.mock.calls.length).toBeGreaterThan(1));
    expect(await screen.findByText('МедТабло')).toBeTruthy();
    expect(document.title).toBe('Вхід — МедТабло');
    await signIn();
    expect(sentBody(fetch)).toEqual({ login: 'admin', password: 'secret' });
  });

  it('keeps the restriction when the branding cannot be loaded', async () => {
    const fetch = setup(() => json(429, errBody('rate_limited', 'x')));
    await waitFor(() => expect(fetch.mock.calls.length).toBeGreaterThan(1));
    expect(screen.getByText('МедТабло')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    await signIn();
    expect(sentBody(fetch).clinic).toBe(SLUG);
  });

  it('keeps the restriction when the branding request fails on the network', async () => {
    const fetch = setup(() => {
      throw new TypeError('Failed to fetch');
    });
    await waitFor(() => expect(fetch.mock.calls.length).toBeGreaterThan(1));
    expect(screen.getByText('МедТабло')).toBeTruthy();
    await signIn();
    expect(sentBody(fetch).clinic).toBe(SLUG);
  });

  it('the general page asks for no branding', async () => {
    const fetch = setup(() => json(200, NOTHING), '/');
    await screen.findByLabelText('Логін');
    await signIn();
    expect(fetch.mock.calls.some(([url]) => String(url).includes('/public/'))).toBe(false);
    expect(sentBody(fetch)).toEqual({ login: 'admin', password: 'secret' });
  });

  it('/organization/login is the general sign-in: no branding is asked for', async () => {
    const fetch = setup(() => json(200, NOTHING), '/organization/login');
    await screen.findByLabelText('Логін');
    await signIn();
    expect(fetch.mock.calls.some(([url]) => String(url).includes('/public/'))).toBe(false);
    expect(sentBody(fetch)).toEqual({ login: 'admin', password: 'secret' });
  });
});

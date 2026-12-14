// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.js';
import { errBody, json, makeUser, mockApi } from '../../test/helpers.js';

const EXCHANGE = 'POST /api/auth/impersonation/exchange';

beforeEach(() => {
  vi.stubEnv('BASE_URL', '/organization/');
  window.history.replaceState(null, '', '/organization/impersonate#ticket=abc123');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  window.history.replaceState(null, '', '/');
});

describe('impersonation exchange page', () => {
  it('trades the ticket, removes it from the address and opens the cabinet', async () => {
    let urlAtExchange = '';
    const fetchMock = mockApi({
      'GET /api/auth/me': () =>
        json(200, {
          user: makeUser('owner'),
          impersonation: {
            organizationName: 'Поліклініка № 1',
            by: 'ops@platform.example',
            expiresAt: '2099-01-01T00:00:00.000Z',
          },
        }),
      [EXCHANGE]: () => {
        urlAtExchange = window.location.href;
        return json(200, { ok: true });
      },
      'GET /api/floors': () => json(200, { items: [] }),
      'GET /api/doctors': () => json(200, { items: [] }),
      'GET /api/users': () => json(200, { items: [] }),
    });
    render(<App />);
    expect(await screen.findByRole('navigation', { name: 'Розділи' })).toBeTruthy();
    // The ticket left the address before the request was even answered.
    expect(urlAtExchange).not.toContain('ticket');
    expect(window.location.search).toBe('');
    expect(window.location.hash).not.toContain('ticket');
    expect(window.location.pathname).not.toContain('impersonate');
    const sent = fetchMock.mock.calls.filter(([u]) => u === '/api/auth/impersonation/exchange');
    expect(sent).toHaveLength(1);
    expect(JSON.parse(String(sent[0]![1]!.body))).toEqual({ ticket: 'abc123' });
    expect(await screen.findByText(/Режим підтримки/)).toBeTruthy();
  });

  it('explains an invalid ticket and links to the sign-in', async () => {
    mockApi({
      'GET /api/auth/me': () => json(401, errBody('unauthorized', 'x')),
      [EXCHANGE]: () => json(401, errBody('unauthorized', 'x')),
    });
    render(<App />);
    expect(
      await screen.findByRole('heading', { name: 'Посилання недійсне або застаріло' }),
    ).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Перейти до сторінки входу' });
    expect(link.getAttribute('href')).toBe('/organization/');
    expect(window.location.search).toBe('');
    expect(window.location.hash).not.toContain('ticket');
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('treats a missing ticket as invalid without asking the server', async () => {
    window.history.replaceState(null, '', '/organization/impersonate');
    const fetchMock = mockApi({
      'GET /api/auth/me': () => json(401, errBody('unauthorized', 'x')),
    });
    render(<App />);
    expect(
      await screen.findByRole('heading', { name: 'Посилання недійсне або застаріло' }),
    ).toBeTruthy();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(fetchMock.mock.calls.some(([u]) => u === '/api/auth/impersonation/exchange')).toBe(
      false,
    );
  });

  it('shows the same page when the server is unreachable', async () => {
    mockApi({
      'GET /api/auth/me': () => json(401, errBody('unauthorized', 'x')),
      [EXCHANGE]: () => {
        throw new TypeError('network');
      },
    });
    render(<App />);
    expect(
      await screen.findByRole('heading', { name: 'Посилання недійсне або застаріло' }),
    ).toBeTruthy();
    expect(screen.getByText('Немає зв’язку з сервером')).toBeTruthy();
  });
});

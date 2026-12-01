// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { vi } from 'vitest';
import { AuthProvider, useAuth } from './AuthProvider.js';
import { errBody, json, makeUser, mockApi } from '../test/helpers.js';

function Probe() {
  const { status, user, notice, login, logout } = useAuth();
  return (
    <div>
      <p data-testid="status">{status}</p>
      <p data-testid="user">{user?.login ?? '-'}</p>
      <p data-testid="notice">{notice ?? '-'}</p>
      <button onClick={() => void login('admin', 'pw').catch(() => undefined)}>login</button>
      <button onClick={() => void logout()}>logout</button>
    </div>
  );
}

const renderProbe = () =>
  render(
    <AuthProvider>
      <Probe />
    </AuthProvider>,
  );

afterEach(() => vi.unstubAllGlobals());

describe('AuthProvider', () => {
  it('loads the user from /api/auth/me on start', async () => {
    mockApi({ 'GET /api/auth/me': () => json(200, { user: makeUser('admin') }) });
    renderProbe();
    expect(screen.getByTestId('status').textContent).toBe('loading');
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('authenticated'));
    expect(screen.getByTestId('user').textContent).toBe('admin');
  });

  it('treats an invalid /me body as anonymous (bad_response) and logs it', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockApi({ 'GET /api/auth/me': () => json(200, { user: { id: 1 } }) });
    renderProbe();
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('anonymous'));
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ code: 'bad_response' }));
    spy.mockRestore();
  });

  it('treats 401 on start as anonymous without a notice', async () => {
    mockApi({ 'GET /api/auth/me': () => json(401, errBody('unauthorized', 'x')) });
    renderProbe();
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('anonymous'));
    expect(screen.getByTestId('notice').textContent).toBe('-');
  });

  it('logs in and out', async () => {
    mockApi({
      'GET /api/auth/me': () => json(401, errBody('unauthorized', 'x')),
      'POST /api/auth/login': () => json(200, { user: makeUser('editor') }),
      'POST /api/auth/logout': () => new Response(null, { status: 204 }),
    });
    renderProbe();
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('anonymous'));
    await userEvent.click(screen.getByText('login'));
    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('editor'));
    await userEvent.click(screen.getByText('logout'));
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('anonymous'));
  });

  it('shows the session-expired notice when a later call returns 401', async () => {
    mockApi({
      'GET /api/auth/me': () => json(200, { user: makeUser('admin') }),
      'GET /api/audit': () => json(401, errBody('unauthorized', 'x')),
    });
    const { request } = await import('../api/client.js');
    renderProbe();
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('authenticated'));
    await request('GET', '/api/audit').catch(() => undefined);
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('anonymous'));
    expect(screen.getByTestId('notice').textContent).toBe('Сеанс завершився — увійдіть знову');
  });

  it('goes anonymous on logout even if the request fails', async () => {
    mockApi({
      'GET /api/auth/me': () => json(200, { user: makeUser('admin') }),
      'POST /api/auth/logout': () => json(500, errBody('internal', 'x')),
    });
    renderProbe();
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('authenticated'));
    await userEvent.click(screen.getByText('logout'));
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('anonymous'));
  });
});

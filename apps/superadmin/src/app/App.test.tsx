// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { request } from '../api/client.js';
import { errBody, json, makeUser, mockApi } from '../test/helpers.js';
import { App } from './App.js';

type Routes = Parameters<typeof mockApi>[0];
const anonymous: Routes = {
  'GET /api/platform/auth/me': () => json(401, errBody('unauthorized', 'x')),
};
/** The first section loads its data as soon as it is shown. */
const dashboard: Routes = {
  'GET /api/platform/dashboard': () =>
    json(200, {
      generatedAt: '2026-12-09T10:00:00.000Z',
      today: '2026-12-09',
      failed: [],
      clients: {
        total: 0,
        withoutAccess: 0,
        byStatus: { trial: 0, active: 0, past_due: 0, suspended: 0, closed: 0 },
      },
      expiring: { within7: 0, within30: 0, items: [] },
      screens: { paired: 0, online: 0, offline: 0 },
      services: {
        db: 'ok',
        accessStatusJob: { enabled: true, stale: false, lastSuccessAt: null },
        alerts: { status: 'ok', problem: false, lastSuccessAt: null },
        problems: [],
      },
    }),
};
const clients: Routes = {
  ...dashboard,
  'GET /api/platform/clients/options': () =>
    json(200, { today: '2026-12-08', regions: [], products: [], plans: [] }),
  'GET /api/platform/clients?': () => json(200, { total: 0, page: 1, pageSize: 50, items: [] }),
};
const signedIn = (role: 'owner' | 'manager'): Routes => ({
  ...clients,
  'GET /api/platform/auth/me': () => json(200, { user: makeUser(role) }),
  'POST /api/platform/auth/logout': () => new Response(null, { status: 204 }),
});

const navNames = () =>
  within(screen.getByRole('navigation', { name: 'Розділи' }))
    .getAllByRole('link')
    .map((a) => a.textContent);

const fill = async (code = '123 456') => {
  await userEvent.type(await screen.findByLabelText('Email'), 'owner@example.org');
  await userEvent.type(screen.getByLabelText('Пароль'), 'a long password');
  await userEvent.type(screen.getByLabelText('Код із застосунку'), code);
  await userEvent.click(screen.getByRole('button', { name: 'Увійти' }));
};

beforeEach(() => {
  window.location.hash = '';
  document.title = '';
});
afterEach(() => vi.unstubAllGlobals());

describe('sign-in', () => {
  it('shows a labelled form with the TOTP field, focus on email and a page title', async () => {
    mockApi(anonymous);
    render(<App />);
    const email = await screen.findByLabelText('Email');
    expect(document.activeElement).toBe(email);
    await waitFor(() => expect(document.title).toBe('Вхід — МедТабло суперадмінка'));
    expect(email.getAttribute('autocomplete')).toBe('username');
    const code = screen.getByLabelText('Код із застосунку');
    expect(code.getAttribute('autocomplete')).toBe('one-time-code');
    expect(code.getAttribute('inputmode')).toBe('numeric');
  });

  it('sends email, password and the code without spaces, then shows the shell', async () => {
    const fetchMock = mockApi({
      ...anonymous,
      ...clients,
      'POST /api/platform/auth/login': () => json(200, { user: makeUser('owner') }),
    });
    render(<App />);
    await fill();
    const heading = await screen.findByRole('heading', { level: 1, name: 'Огляд' });
    expect(document.activeElement).toBe(heading);
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')!;
    expect(JSON.parse(String(post[1]!.body))).toEqual({
      email: 'owner@example.org',
      password: 'a long password',
      code: '123456',
    });
  });

  it('does not send an incomplete form and points at the field', async () => {
    const fetchMock = mockApi(anonymous);
    render(<App />);
    await fill('123');
    expect((await screen.findByRole('alert')).textContent).toBe('Код складається з 6 цифр');
    const code = screen.getByLabelText('Код із застосунку');
    expect(code.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(code);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
  });

  it.each([
    [401, 'invalid_credentials', 'Невірний email, пароль або код підтвердження'],
    [423, 'account_locked', 'Забагато невдалих спроб входу. Спробуйте пізніше.'],
    [429, 'too_many_requests', 'Забагато запитів. Зачекайте хвилину.'],
    [403, 'csrf_origin', 'Недостатньо прав'],
    [500, 'internal_error', 'Не вдалося увійти. Спробуйте ще раз.'],
  ])('answers %i in Ukrainian and clears the used code', async (status, code, text) => {
    mockApi({
      ...anonymous,
      'POST /api/platform/auth/login': () => json(status, errBody(code, 'server text')),
    });
    render(<App />);
    await fill();
    expect((await screen.findByRole('alert')).textContent).toBe(text);
    expect((screen.getByLabelText('Код із застосунку') as HTMLInputElement).value).toBe('');
  });

  it('offers a retry when the server cannot be reached at start', async () => {
    let up = false;
    mockApi({
      ...clients,
      'GET /api/platform/auth/me': () => {
        if (!up) throw new TypeError('Failed to fetch');
        return json(200, { user: makeUser('owner') });
      },
    });
    render(<App />);
    expect((await screen.findByRole('alert')).textContent).toBe('Немає зв’язку з сервером');
    up = true;
    await userEvent.click(screen.getByRole('button', { name: 'Спробувати ще раз' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Огляд' })).toBeTruthy();
  });
});

describe('shell', () => {
  it('owner sees every section; each has its own title', async () => {
    mockApi(signedIn('owner'));
    render(<App />);
    await screen.findByRole('heading', { level: 1 });
    expect(navNames()).toEqual([
      'Огляд',
      'Клієнти',
      'Партнери',
      'Продукти',
      'Схеми й шаблони',
      'Екрани',
      'Підтримка',
      'База знань',
      'Android',
      'Моніторинг',
      'Налаштування',
      'Команда',
      'Журнал',
    ]);
    expect(screen.getByText('Власник')).toBeTruthy();
    for (const name of ['Продукти', 'Екрани', 'Журнал', 'Клієнти', 'Огляд']) {
      await userEvent.click(screen.getByRole('link', { name }));
      const heading = await screen.findByRole('heading', { level: 1, name });
      expect(document.activeElement).toBe(heading);
      await waitFor(() => expect(document.title).toBe(`${name} — МедТабло суперадмінка`));
      expect(screen.getByRole('link', { name }).getAttribute('aria-current')).toBe('page');
    }
  });

  it('a partner sees only its two sections; every platform address leads back to them', async () => {
    window.location.hash = '#/clients';
    mockApi({
      'GET /api/platform/auth/me': () => json(200, { user: makeUser('partner') }),
      'GET /api/platform/partner/clients?': () =>
        json(200, { total: 0, page: 1, pageSize: 50, items: [] }),
      'GET /api/platform/partner/overview': () =>
        json(200, {
          partner: {
            id: 'p',
            name: 'Партнер',
            quota: { maxClients: 2, maxAccesses: 2 },
            used: { clients: 0, accesses: 0 },
            scheme: { kind: 'commission', rateBp: 1000, text: '10 %' },
          },
        }),
    });
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: 'Мої клієнти' });
    expect(navNames()).toEqual(['Мої клієнти', 'Мої продажі']);
    expect(screen.getByText('Партнер', { selector: 'span' })).toBeTruthy();
    await waitFor(() => expect(window.location.hash).toBe('#/my-clients'));
    for (const hash of ['#/team', '#/journal', '#/partners', '#/settings']) {
      window.location.hash = hash;
      await waitFor(() => expect(window.location.hash).toBe('#/my-clients'));
    }
  });

  it('manager has no journal, not even by its address', async () => {
    window.location.hash = '#/journal';
    mockApi(signedIn('manager'));
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: 'Огляд' });
    expect(navNames()).toEqual([
      'Огляд',
      'Клієнти',
      'Партнери',
      'Продукти',
      'Схеми й шаблони',
      'Екрани',
      'Підтримка',
      'База знань',
      'Android',
      'Моніторинг',
      'Налаштування',
    ]);
    await waitFor(() => expect(window.location.hash).toBe('#/dashboard'));
  });

  it('a 401 of any later request returns to the sign-in with a notice', async () => {
    mockApi({
      ...signedIn('owner'),
      'GET /api/platform/anything': () => json(401, errBody('unauthorized', 'x')),
    });
    render(<App />);
    await screen.findByRole('heading', { level: 1 });
    await act(() => request('GET', '/api/platform/anything').catch(() => undefined));
    expect(await screen.findByLabelText('Email')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Сеанс завершено. Увійдіть знову.');
  });

  it('signs out', async () => {
    mockApi(signedIn('owner'));
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Вийти' }));
    expect(await screen.findByLabelText('Email')).toBeTruthy();
  });

  it('does not pretend to be signed out when the server did not confirm', async () => {
    mockApi({
      ...signedIn('owner'),
      'POST /api/platform/auth/logout': () => json(500, errBody('internal_error', 'x')),
    });
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Вийти' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Не вдалося вийти');
    expect(screen.getByRole('navigation', { name: 'Розділи' })).toBeTruthy();
  });

  it('has a skip link as the first stop', async () => {
    mockApi(signedIn('owner'));
    render(<App />);
    await screen.findByRole('heading', { level: 1 });
    await userEvent.tab();
    expect(document.activeElement?.textContent).toBe('Перейти до вмісту');
    await userEvent.keyboard('{Enter}');
    expect(document.activeElement?.tagName).toBe('H1');
  });
});

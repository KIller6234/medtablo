// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Role } from '@medtablo/shared';
import { App } from './App.js';
import { errBody, json, makeUser, mockApi } from '../test/helpers.js';

// Menu order: clinic tabs, then the shared ones; widget, API, letters, notifications and help are
// reachable by their address only.
const ALL = [
  'Розклад',
  'Поверхи',
  'Екрани',
  'Черга',
  'Вигляд',
  'Мови',
  'Інтеграції',
  'Тривоги',
  'Користувачі',
  'Журнал',
  'Підтримка',
];

const expected: Record<Role, string[]> = {
  owner: ALL,
  admin: ALL,
  editor: ['Розклад', 'Поверхи', 'Екрани', 'Черга', 'Вигляд', 'Мови', 'Тривоги'],
  viewer: ['Екрани', 'Черга', 'Вигляд', 'Мови', 'Тривоги'],
};

const first: Record<Role, string> = {
  owner: 'Розклад',
  admin: 'Розклад',
  editor: 'Розклад',
  viewer: 'Екрани',
};

async function open(role: Role) {
  mockApi({
    'GET /api/auth/me': () => json(200, { user: makeUser(role) }),
    // The schedule tab (first tab for staff) loads these.
    'GET /api/floors': () => json(200, { items: [] }),
    'GET /api/doctors': () => json(200, { items: [] }),
    'GET /api/users': () => json(200, { items: [] }),
    'GET /api/audit?limit=50': () => json(200, { items: [], nextCursor: null }),
    // The screens tab (first tab for a viewer) loads this.
    'GET /api/screens': () => json(200, { items: [], serverTime: '2026-01-05T12:00:00.000Z' }),
  });
  render(<App />);
  return screen.findByRole('navigation', { name: 'Розділи' });
}

const resetHash = () => window.history.replaceState(null, '', window.location.pathname);

// jsdom applies `location.replace(#hash)` from the previous test's Shell asynchronously, so the
// hash is reset before each test as well (replaceState is synchronous and fires no hashchange).
beforeEach(() => {
  resetHash();
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetHash();
});

describe('Shell', () => {
  it.each(['owner', 'admin', 'editor', 'viewer'] as const)(
    'shows the right tabs for %s',
    async (role) => {
      const nav = await open(role);
      const names = within(nav)
        .getAllByRole('link')
        .map((a) => a.textContent);
      expect(names).toEqual(expected[role]);
    },
  );

  it.each(['owner', 'admin', 'editor', 'viewer'] as const)(
    'opens the first allowed tab for %s',
    async (role) => {
      const nav = await open(role);
      const current = within(nav).getByRole('link', { current: 'page' });
      expect(current.textContent).toBe(first[role]);
      expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe(first[role]);
    },
  );

  it('shows user name and role in the header, and a skip link', async () => {
    await open('editor');
    const header = screen.getByRole('banner');
    expect(within(header).getByText('Користувач editor')).toBeTruthy();
    expect(within(header).getByText('Редактор')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Перейти до вмісту' }).getAttribute('href')).toBe(
      '#main',
    );
  });

  it.each(['owner', 'admin', 'editor', 'viewer'] as const)(
    'offers the own password change to %s',
    async (role) => {
      await open(role);
      await userEvent.click(
        within(screen.getByRole('banner')).getByRole('button', { name: 'Змінити пароль' }),
      );
      expect(screen.getByRole('dialog', { name: 'Зміна пароля' })).toBeTruthy();
    },
  );

  it('moves focus to the heading on tab change', async () => {
    const nav = await open('admin');
    await userEvent.click(within(nav).getByRole('link', { name: 'Користувачі' }));
    await screen.findByRole('heading', { level: 1, name: 'Користувачі' });
    await userEvent.click(within(nav).getByRole('link', { name: 'Журнал' }));
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Журнал'),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 })),
    );
    const main = screen.getByRole('main');
    expect(main.getAttribute('aria-labelledby')).toBe(screen.getByRole('heading', { level: 1 }).id);
    expect(main.hasAttribute('tabindex')).toBe(false);
    expect(within(nav).getByRole('link', { current: 'page' }).textContent).toBe('Журнал');
  });

  it('redirects a forbidden hash to the first allowed tab', async () => {
    window.location.hash = '#/users';
    const nav = await open('viewer');
    expect(within(nav).getByRole('link', { current: 'page' }).textContent).toBe('Екрани');
    expect(window.location.hash).toBe('#/screens');
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Екрани');
  });

  it('moves aria-current when the hash changes', async () => {
    const nav = await open('admin');
    await screen.findByRole('heading', { level: 1, name: 'Розклад' });
    act(() => {
      window.location.hash = '#/audit';
    });
    await waitFor(() =>
      expect(within(nav).getByRole('link', { current: 'page' }).textContent).toBe('Журнал'),
    );
    expect(within(nav).getAllByRole('link', { current: 'page' })).toHaveLength(1);
  });

  it('sets document.title to "<tab> — МедТабло"', async () => {
    const nav = await open('admin');
    await waitFor(() => expect(document.title).toBe('Розклад — МедТабло'));
    await userEvent.click(within(nav).getByRole('link', { name: 'Мови' }));
    await waitFor(() => expect(document.title).toBe('Мови — МедТабло'));
  });

  describe('login focus and title', () => {
    const loginRoutes = {
      'POST /api/auth/login': () => json(200, { user: makeUser('admin') }),
      'GET /api/floors': () => json(200, { items: [] }),
      'GET /api/doctors': () => json(200, { items: [] }),
    };

    it('login page title is "Вхід — МедТабло"', async () => {
      document.title = 'Розклад — МедТабло';
      mockApi({
        'GET /api/auth/me': () => json(401, errBody('unauthorized', 'x')),
        ...loginRoutes,
      });
      render(<App />);
      await screen.findByLabelText('Логін');
      expect(document.title).toBe('Вхід — МедТабло');
    });

    it('focuses the <h1> after a login, not after a page reload with a live session', async () => {
      mockApi({
        'GET /api/auth/me': () => json(401, errBody('unauthorized', 'x')),
        ...loginRoutes,
      });
      render(<App />);
      await userEvent.type(await screen.findByLabelText('Логін'), 'admin');
      await userEvent.type(screen.getByLabelText('Пароль'), 'secret');
      await userEvent.click(screen.getByRole('button', { name: 'Увійти' }));
      const h1 = await screen.findByRole('heading', { level: 1, name: 'Розклад' });
      await waitFor(() => expect(document.activeElement).toBe(h1));
    });

    it('keeps the skip link first in Tab order on a reload with a live session', async () => {
      await open('admin');
      await screen.findByRole('heading', { level: 1, name: 'Розклад' });
      expect(document.activeElement).toBe(document.body);
    });
  });

  describe('mobile menu', () => {
    const menuButton = () => screen.getByRole('button', { name: 'Меню' });

    it('toggles aria-expanded and points aria-controls at the tab list', async () => {
      await open('admin');
      const btn = menuButton();
      expect(btn.getAttribute('aria-expanded')).toBe('false');
      const controlled = document.getElementById(btn.getAttribute('aria-controls') ?? '');
      expect(controlled).not.toBeNull();
      expect(within(controlled as HTMLElement).getAllByRole('link').length).toBe(ALL.length);
      await userEvent.click(btn);
      expect(btn.getAttribute('aria-expanded')).toBe('true');
      await userEvent.click(btn);
      expect(btn.getAttribute('aria-expanded')).toBe('false');
    });

    it('closes on Escape and returns focus to the button', async () => {
      const nav = await open('admin');
      const btn = menuButton();
      await userEvent.click(btn);
      within(nav).getAllByRole('link')[2]?.focus();
      await userEvent.keyboard('{Escape}');
      expect(btn.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(btn);
    });

    it('closes after a tab is chosen', async () => {
      const nav = await open('admin');
      const btn = menuButton();
      await userEvent.click(btn);
      await userEvent.click(within(nav).getByRole('link', { name: 'Мови' }));
      expect(btn.getAttribute('aria-expanded')).toBe('false');
    });
  });

  it('logs out and returns to the login form', async () => {
    mockApi({
      'GET /api/auth/me': () => json(200, { user: makeUser('admin') }),
      'POST /api/auth/logout': () => new Response(null, { status: 204 }),
    });
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Вийти' }));
    expect(await screen.findByLabelText('Логін')).toBeTruthy();
  });

  it('shows the login page with the expiry notice (role=status) after a 401', async () => {
    mockApi({
      'GET /api/auth/me': () => json(200, { user: makeUser('admin') }),
      'GET /api/audit': () => json(401, errBody('unauthorized', 'x')),
    });
    render(<App />);
    await screen.findByRole('navigation', { name: 'Розділи' });
    const { request } = await import('../api/client.js');
    await request('GET', '/api/audit').catch(() => undefined);
    const notice = await screen.findByText('Сеанс завершився — увійдіть знову');
    expect(notice.getAttribute('role')).toBe('status');
    expect(await screen.findByLabelText('Логін')).toBeTruthy();
  });
});

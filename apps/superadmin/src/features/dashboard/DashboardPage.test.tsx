// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Dashboard } from '../../api/dashboard.js';
import { errBody, json, mockApi } from '../../test/helpers.js';
import { DashboardPage } from './DashboardPage.js';

const LONG =
  'Комунальне некомерційне підприємство «Міська клінічна лікарня швидкої допомоги» '.repeat(2);

const full: Dashboard = {
  generatedAt: '2026-12-09T10:00:00.000Z',
  today: '2026-12-09',
  failed: [],
  clients: {
    total: 9,
    withoutAccess: 2,
    byStatus: { trial: 1, active: 4, past_due: 1, suspended: 0, closed: 3 },
  },
  expiring: {
    within7: 2,
    within30: 25,
    items: [
      {
        clientId: 'c1',
        client: LONG,
        product: 'МедТабло',
        status: 'active',
        endsOn: '2026-12-09',
        daysLeft: 0,
      },
      {
        clientId: 'c2',
        client: 'Поліклініка №2',
        product: 'МедТабло',
        status: 'trial',
        endsOn: '2026-12-12',
        daysLeft: 3,
      },
    ],
  },
  screens: { paired: 10, online: 7, offline: 3 },
  services: {
    db: 'ok',
    accessStatusJob: { enabled: true, stale: false, lastSuccessAt: '2026-12-09T03:00:00.000Z' },
    alerts: { status: 'ok', problem: false, lastSuccessAt: '2026-12-09T09:59:00.000Z' },
    problems: [],
  },
  events: {
    items: [
      {
        id: 'e1',
        at: '2026-12-09T09:00:00.000Z',
        actor: 'owner@example.org',
        actorType: 'platform',
        action: 'entitlement.extend',
        reason: 'Оплата за рік',
        client: { id: 'c2', name: 'Поліклініка №2' },
      },
    ],
  },
};
const URL = 'GET /api/platform/dashboard';
afterEach(() => vi.unstubAllGlobals());

describe('dashboard', () => {
  it('shows the statuses as links to the filtered client list', async () => {
    mockApi({ [URL]: () => json(200, full) });
    render(<DashboardPage />);
    const stats = await screen.findByRole('list', { name: 'Клієнти за статусом доступу' });
    const active = within(stats).getByRole('link', { name: /Активний/ });
    expect(active.getAttribute('href')).toBe('#/clients?status=active');
    expect(active.textContent).toContain('4');
    expect(
      within(stats)
        .getByRole('link', { name: /Закритий/ })
        .getAttribute('href'),
    ).toBe('#/clients?status=closed');
    expect(within(stats).getByText('Без доступу').parentElement?.textContent).toContain('2');
    expect(within(stats).getByText('Усього клієнтів').parentElement?.textContent).toContain('9');
  });

  it('lists the expiring accesses with a link to the client, and the 7/30 day counts', async () => {
    mockApi({ [URL]: () => json(200, full) });
    render(<DashboardPage />);
    const table = await screen.findByRole('table', { name: 'Найближчі завершення доступів' });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(3);
    const first = within(rows[1]!);
    expect(first.getByRole('link').getAttribute('href')).toBe('#/clients/c1');
    expect(first.getByRole('link').textContent).toBe(LONG); // never cut
    expect(first.getByText('09.12.2026')).toBeTruthy();
    expect(first.getByText('сьогодні')).toBeTruthy();
    expect(within(rows[2]!).getByText('3 дн.')).toBeTruthy();
    expect(screen.getByText('Доступів за 7 днів').parentElement?.textContent).toContain('2');
    expect(screen.getByText('Доступів за 30 днів').parentElement?.textContent).toContain('25');
    expect(screen.getByText('Показано найближчі 2 із 25.')).toBeTruthy();
  });

  it('shows screens with links to the list, and the services', async () => {
    mockApi({ [URL]: () => json(200, full) });
    render(<DashboardPage />);
    const online = await screen.findByRole('link', { name: /На зв’язку/ });
    expect(online.getAttribute('href')).toBe('#/screens?status=online');
    expect(online.textContent).toContain('7');
    expect(screen.getByRole('link', { name: /Немає зв’язку/ }).getAttribute('href')).toBe(
      '#/screens?status=offline',
    );
    const services = screen.getByRole('region', { name: 'Стан сервісів' });
    expect(within(services).getByText('База даних').parentElement?.textContent).toContain('Працює');
    expect(within(services).queryByText('Є проблеми, які потребують уваги')).toBeNull();
  });

  it('flags a service that is down in words, not only in colour', async () => {
    const bad = {
      ...full,
      services: {
        ...full.services!,
        db: 'down' as const,
        accessStatusJob: { enabled: true, stale: true, lastSuccessAt: null },
        alerts: { status: 'no_data', problem: true, lastSuccessAt: null },
        problems: ['db_down'],
      },
    };
    mockApi({ [URL]: () => json(200, bad) });
    render(<DashboardPage />);
    const services = await screen.findByRole('region', { name: 'Стан сервісів' });
    expect(within(services).getByText('Недоступна')).toBeTruthy();
    expect(within(services).getByText('Не виконувалась понад 26 годин')).toBeTruthy();
    expect(within(services).getByText('Немає даних')).toBeTruthy();
    expect(within(services).getByText('Є проблеми, які потребують уваги')).toBeTruthy();
  });

  it('shows the journal block with a link for the owner and nothing for the manager', async () => {
    mockApi({ [URL]: () => json(200, full) });
    const { unmount } = render(<DashboardPage />);
    const events = await screen.findByRole('table', { name: 'Події журналу' });
    expect(within(events).getByText('Оплата за рік')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Увесь журнал' }).getAttribute('href')).toBe(
      '#/journal',
    );
    unmount();

    const { events: _owner, ...manager } = full;
    void _owner;
    mockApi({ [URL]: () => json(200, manager) });
    render(<DashboardPage />);
    await screen.findByRole('list', { name: 'Клієнти за статусом доступу' });
    expect(screen.queryByText('Останні події журналу')).toBeNull();
  });

  it('shows the empty states of an empty platform', async () => {
    mockApi({
      [URL]: () =>
        json(200, {
          ...full,
          clients: {
            total: 0,
            withoutAccess: 0,
            byStatus: { trial: 0, active: 0, past_due: 0, suspended: 0, closed: 0 },
          },
          expiring: { within7: 0, within30: 0, items: [] },
          screens: { paired: 0, online: 0, offline: 0 },
          events: { items: [] },
        }),
    });
    render(<DashboardPage />);
    expect(await screen.findByText('Клієнтів ще немає.')).toBeTruthy();
    expect(screen.getByText('Найближчі 30 днів жоден доступ не закінчується.')).toBeTruthy();
    expect(screen.getByText('Підключених екранів ще немає.')).toBeTruthy();
    expect(screen.getByText('Подій ще немає.')).toBeTruthy();
  });

  it('a failed block shows its own message and leaves the others alone', async () => {
    mockApi({
      [URL]: () =>
        json(200, { ...full, services: null, screens: null, failed: ['screens', 'services'] }),
    });
    render(<DashboardPage />);
    await screen.findByRole('list', { name: 'Клієнти за статусом доступу' });
    const services = screen.getByRole('region', { name: 'Стан сервісів' });
    expect(within(services).getByRole('alert').textContent).toBe('Цей блок зараз недоступний.');
    expect(screen.getByRole('region', { name: 'Екрани' })).toBeTruthy();
    expect(screen.getAllByText('Цей блок зараз недоступний.')).toHaveLength(2);
    expect(screen.getByRole('table', { name: 'Найближчі завершення доступів' })).toBeTruthy();
  });

  it('shows a loading state, then an error with a retry when the request fails', async () => {
    let calls = 0;
    mockApi({
      [URL]: () => (++calls === 1 ? json(500, errBody('internal_error', 'Збій')) : json(200, full)),
    });
    render(<DashboardPage />);
    expect(screen.getByRole('status').textContent).toContain('Завантаження');
    expect((await screen.findByRole('alert')).textContent).toBe('Збій');
    await userEvent.click(screen.getByRole('button', { name: 'Спробувати ще раз' }));
    expect(await screen.findByRole('list', { name: 'Клієнти за статусом доступу' })).toBeTruthy();
  });

  it('refreshes on demand', async () => {
    const fn = mockApi({ [URL]: () => json(200, full) });
    render(<DashboardPage />);
    await screen.findByRole('list', { name: 'Клієнти за статусом доступу' });
    await userEvent.click(screen.getByRole('button', { name: 'Оновити' }));
    await vi.waitFor(() => expect(fn).toHaveBeenCalledTimes(2));
  });

  it('announces a manual refresh with its time', async () => {
    mockApi({ [URL]: () => json(200, full) });
    render(<DashboardPage />);
    await screen.findByRole('list', { name: 'Клієнти за статусом доступу' });
    const live = () =>
      screen
        .getAllByRole('status')
        .map((el) => el.textContent)
        .join('|');
    expect(live()).not.toMatch(/Оновлено о/);
    await userEvent.click(screen.getByRole('button', { name: 'Оновити' }));
    await vi.waitFor(() => expect(live()).toMatch(/Оновлено о \d{2}:\d{2}/));
  });

  it('gives the full name of a long client in the title of its link', async () => {
    mockApi({ [URL]: () => json(200, full) });
    render(<DashboardPage />);
    const table = await screen.findByRole('table', { name: 'Найближчі завершення доступів' });
    expect(within(table).getAllByRole('link')[0]!.getAttribute('title')).toBe(LONG);
  });
});

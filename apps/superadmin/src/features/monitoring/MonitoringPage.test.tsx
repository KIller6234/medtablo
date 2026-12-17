// @vitest-environment jsdom
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errBody, json, mockApi } from '../../test/helpers.js';
import { MonitoringPage } from './MonitoringPage.js';

const healthy = {
  time: '2026-12-15T10:00:00.000Z',
  db: 'ok',
  accessStatusJob: {
    enabled: true,
    lastRunAt: '2026-12-15T03:00:00.000Z',
    lastSuccessAt: '2026-12-15T03:00:00.000Z',
    stale: false,
  },
  alerts: {
    status: 'ok',
    hasData: true,
    problem: false,
    consecutiveErrors: 0,
    lastErrorKind: null,
    lastSuccessAt: '2026-12-15T09:59:40.000Z',
    snapshotAgeSec: 20,
  },
  screens: { paired: 12, online: 11, offline: 1 },
  disk: { status: 'ok', freePercent: 64, freeGb: 120.5 },
  backup: { status: 'ok', ageHours: 5 },
  notifications: { channel: 'telegram' },
  problems: [],
};
const sick = {
  ...healthy,
  db: 'down',
  accessStatusJob: { ...healthy.accessStatusJob, stale: true },
  alerts: { ...healthy.alerts, status: 'no_data', problem: true, lastErrorKind: 'timeout' },
  screens: { paired: 10, online: 2, offline: 8 },
  disk: { status: 'low', freePercent: 4, freeGb: 3.2 },
  backup: { status: 'stale', ageHours: 49 },
  notifications: { channel: 'console' },
  problems: [
    'db_down',
    'access_job_stale',
    'alerts_poller',
    'screens_offline',
    'disk_low',
    'backup_stale',
  ],
};

beforeEach(() => {
  window.location.hash = '#/monitoring';
});
afterEach(() => {
  sessionStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('monitoring page', () => {
  it('shows every service with its status, the time of the check and no problems when healthy', async () => {
    mockApi({ 'GET /api/platform/monitoring': () => json(200, healthy) });
    render(<MonitoringPage />);
    const services = await screen.findByRole('region', { name: 'Стан сервісів' });
    const text = services.textContent ?? '';
    for (const part of [
      'База даних',
      'Щоденна задача статусів',
      'Опитування тривог',
      'Екрани',
      '12',
      'Диск',
      '64 % вільно',
      'Бекап',
      '5 год тому',
      'Сповіщення',
      'Telegram увімкнено',
    ]) {
      expect(text).toContain(part);
    }
    expect(screen.getByText(/Остання перевірка/)).toBeTruthy();
    expect(screen.getByText('Проблем не виявлено.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('lists the problems in Ukrainian, without paths or error text', async () => {
    mockApi({ 'GET /api/platform/monitoring': () => json(200, sick) });
    render(<MonitoringPage />);
    const problems = await screen.findByRole('region', { name: 'Проблеми' });
    const items = within(problems)
      .getAllByRole('listitem')
      .map((li) => li.textContent);
    expect(items).toEqual([
      'База даних недоступна.',
      'Щоденна задача статусів доступу не виконувалась понад 26 годин.',
      'Опитування повітряних тривог не працює (час очікування вичерпано): на табло карта показує «Немає даних».',
      'Масово немає зв’язку з екранами: 8 із 10.',
      'Мало вільного місця на диску: 4 % (3.2 ГБ).',
      'Останній успішний бекап був 49 год тому.',
    ]);
    expect(document.body.textContent).toContain('Telegram вимкнено');
    expect(document.body.textContent).not.toMatch(/\/var|\/home|token|Bearer/i);
  });

  it('unknown host checks and a missing backup are told plainly', async () => {
    mockApi({
      'GET /api/platform/monitoring': () =>
        json(200, {
          ...healthy,
          screens: null,
          disk: { status: 'unknown', freePercent: null, freeGb: null },
          backup: { status: 'unknown', ageHours: null },
          notifications: { channel: 'off' },
          problems: ['backup_stale'],
        }),
    });
    render(<MonitoringPage />);
    const services = await screen.findByRole('region', { name: 'Стан сервісів' });
    expect(services.textContent).toContain('Невідомо');
    expect(services.textContent).toContain('Не вдалося порахувати');
    expect(document.body.textContent).toContain(
      'Бекап бази ще жодного разу не завершився успішно.',
    );
  });

  it('an unknown problem code from a newer server does not break the page', async () => {
    mockApi({
      'GET /api/platform/monitoring': () => json(200, { ...healthy, problems: ['cpu_hot'] }),
    });
    render(<MonitoringPage />);
    expect(await screen.findByText('Є проблема, що потребує уваги.')).toBeTruthy();
  });

  it('the first failure shows the error with a retry', async () => {
    let fail = true;
    mockApi({
      'GET /api/platform/monitoring': () =>
        fail ? json(500, errBody('internal', 'Збій')) : json(200, healthy),
    });
    render(<MonitoringPage />);
    expect((await screen.findByRole('alert')).textContent).toContain('Збій');
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Спробувати ще раз' }));
    expect(await screen.findByRole('region', { name: 'Стан сервісів' })).toBeTruthy();
  });

  it('the refresh button reloads; the old data stays on the page meanwhile and after a failure', async () => {
    let n = 0;
    let fail = false;
    mockApi({
      'GET /api/platform/monitoring': () => {
        n += 1;
        if (fail) return json(500, errBody('internal', 'Збій'));
        return json(200, { ...healthy, screens: { paired: 12 + n, online: 1, offline: 1 } });
      },
    });
    render(<MonitoringPage />);
    await screen.findByRole('region', { name: 'Стан сервісів' });
    fail = true;
    await userEvent.click(screen.getByRole('button', { name: 'Оновити' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Не вдалося оновити');
    // Still the last good numbers.
    expect(screen.getByRole('region', { name: 'Стан сервісів' }).textContent).toContain('13');
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Оновити' }));
    await vi.waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('announces a manual refresh with its time, and a refresh by itself says nothing', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mockApi({ 'GET /api/platform/monitoring': () => json(200, healthy) });
    render(<MonitoringPage />);
    await screen.findByRole('region', { name: 'Стан сервісів' });
    const live = () =>
      screen
        .getAllByRole('status')
        .map((el) => el.textContent)
        .join('|');
    expect(live()).not.toMatch(/Оновлено о/);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(live()).not.toMatch(/Оновлено о/);
    await userEvent.click(screen.getByRole('button', { name: 'Оновити' }));
    await vi.waitFor(() => expect(live()).toMatch(/Оновлено о \d{2}:\d{2}/));
  });

  it('keeps the list of problems as a list inside one permanent status region', async () => {
    mockApi({ 'GET /api/platform/monitoring': () => json(200, sick) });
    render(<MonitoringPage />);
    const problems = await screen.findByRole('region', { name: 'Проблеми' });
    const status = within(problems).getByRole('status');
    expect(status.tagName).toBe('DIV');
    expect(within(status).getByRole('list').getAttribute('role')).toBeNull();
    expect(within(status).getAllByRole('listitem').length).toBeGreaterThan(0);
  });

  it('refreshes by itself every 30 seconds without removing the content, and stops when unmounted', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fn = mockApi({ 'GET /api/platform/monitoring': () => json(200, healthy) });
    const { unmount } = render(<MonitoringPage />);
    await screen.findByRole('region', { name: 'Стан сервісів' });
    expect(fn).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(fn).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Завантаження…')).toBeNull();
    expect(screen.getByRole('region', { name: 'Стан сервісів' })).toBeTruthy();
    unmount();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('reads at once when the tab becomes visible again', async () => {
    const fn = mockApi({ 'GET /api/platform/monitoring': () => json(200, healthy) });
    render(<MonitoringPage />);
    await screen.findByRole('region', { name: 'Стан сервісів' });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await vi.waitFor(() => expect(fn).toHaveBeenCalledTimes(2));
  });

  it('does not poll while the tab is hidden', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fn = mockApi({ 'GET /api/platform/monitoring': () => json(200, healthy) });
    render(<MonitoringPage />);
    await screen.findByRole('region', { name: 'Стан сервісів' });
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fn).toHaveBeenCalledTimes(1);
    hidden.mockRestore();
  });

  it('has an auto-refresh switch (on by default); off stops the timer and the tab-return read', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fn = mockApi({ 'GET /api/platform/monitoring': () => json(200, healthy) });
    render(<MonitoringPage />);
    await screen.findByRole('region', { name: 'Стан сервісів' });
    const toggle = screen.getByRole('checkbox', { name: 'Автооновлення' });
    expect((toggle as HTMLInputElement).checked).toBe(true);
    await userEvent.click(toggle);
    expect((toggle as HTMLInputElement).checked).toBe(false);
    expect(sessionStorage.getItem('monitoring.autoRefresh')).toBe('off');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(90_000);
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(fn).toHaveBeenCalledTimes(1);
    // The button still works.
    await userEvent.click(screen.getByRole('button', { name: 'Оновити' }));
    await vi.waitFor(() => expect(fn).toHaveBeenCalledTimes(2));
  });

  it('remembers the switch for the session', async () => {
    sessionStorage.setItem('monitoring.autoRefresh', 'off');
    mockApi({ 'GET /api/platform/monitoring': () => json(200, healthy) });
    render(<MonitoringPage />);
    await screen.findByRole('region', { name: 'Стан сервісів' });
    expect(
      (screen.getByRole('checkbox', { name: 'Автооновлення' }) as HTMLInputElement).checked,
    ).toBe(false);
  });

  it('says why the disk and the backup are unknown', async () => {
    mockApi({
      'GET /api/platform/monitoring': () =>
        json(200, {
          ...healthy,
          disk: { status: 'unknown', freePercent: null, freeGb: null },
          backup: { status: 'unknown', ageHours: null },
        }),
    });
    render(<MonitoringPage />);
    const services = await screen.findByRole('region', { name: 'Стан сервісів' });
    expect(services.textContent).toContain('MONITOR_DISK_PATH');
    expect(services.textContent).toContain('BACKUP_DIR');
  });
});

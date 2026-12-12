// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { request } from '../../api/client.js';
import { errBody, json, mockApi } from '../../test/helpers.js';
import { AccessBanner, daysLeft } from './AccessBanner.js';
import { AccessProvider } from './AccessProvider.js';

const NOW = Date.parse('2026-12-10T09:00:00.000Z');
const access = (over: object) => ({
  status: 'active',
  endsAt: null,
  readOnly: false,
  suspendsAt: null,
  options: ['queue'],
  ...over,
});
const show = (body: object) => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  mockApi({ 'GET /api/access': () => json(200, body) });
  return render(
    <AccessProvider>
      <AccessBanner />
    </AccessProvider>,
  );
};
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('daysLeft', () => {
  it('counts the started days up to the end of the last one', () => {
    expect(daysLeft('2026-12-10T21:59:59.999Z', NOW)).toBe(1);
    expect(daysLeft('2026-12-11T21:59:59.999Z', NOW)).toBe(2);
    expect(daysLeft('2026-12-10T08:00:00.000Z', NOW)).toBe(0);
    expect(daysLeft('garbage', NOW)).toBe(0);
  });
});

describe('access banner', () => {
  it('trial: days left, as a status region', async () => {
    show(access({ status: 'trial', endsAt: '2026-12-16T21:59:59.999Z' }));
    const region = await screen.findByRole('region', { name: 'Статус доступу' });
    expect(region.textContent).toContain('Пробний період: залишилось 7 днів');
    expect(region.querySelector('[role="status"]')).not.toBeNull();
  });

  it('trial: singular form', async () => {
    show(access({ status: 'trial', endsAt: '2026-12-10T21:59:59.999Z' }));
    expect((await screen.findByRole('region')).textContent).toContain('залишився 1 день');
  });

  it('past_due: says when the cabinet becomes view-only', async () => {
    show(
      access({
        status: 'past_due',
        endsAt: '2026-12-08T21:59:59.999Z',
        suspendsAt: '2026-12-16T22:00:00.000Z',
      }),
    );
    const text = (await screen.findByRole('region')).textContent!;
    expect(text).toContain('Строк доступу закінчився 08.12.2026');
    expect(text).toContain('17.12.2026');
  });

  it('suspended: view only', async () => {
    show(access({ status: 'suspended', readOnly: true, endsAt: '2026-11-01T21:59:59.999Z' }));
    expect((await screen.findByRole('region')).textContent).toContain(
      'Доступ призупинено: кабінет лише для перегляду',
    );
  });

  it('closed: view and export only, final', async () => {
    show(access({ status: 'closed', readOnly: true, endsAt: '2026-11-01T21:59:59.999Z' }));
    const text = (await screen.findByRole('region')).textContent!;
    expect(text).toContain('Доступ закрито');
    expect(text).toContain('експорт');
    expect(text).toContain('Доступ до сервісу завершено');
    expect(text).toContain('Строк доступу закінчився 01.11.2026');
    expect(text).toContain('Табло закладу показують повідомлення «Доступ завершено»');
  });

  it('closed without an end date: no date line, the rest stays', async () => {
    show(access({ status: 'closed', readOnly: true, endsAt: null }));
    const text = (await screen.findByRole('region')).textContent!;
    expect(text).toContain('Доступ до сервісу завершено');
    expect(text).not.toContain('Строк доступу закінчився');
  });

  it.each(['active', 'none'])('%s: nothing is shown', async (status) => {
    show(access({ status }));
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await Promise.resolve();
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('shows nothing when the answer is unavailable or malformed', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    mockApi({ 'GET /api/access': () => json(200, { status: 'weird' }) });
    render(
      <AccessProvider>
        <AccessBanner />
      </AccessProvider>,
    );
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await Promise.resolve();
    expect(screen.queryByRole('region')).toBeNull();
  });
});

describe('a refused change', () => {
  it('asks the server again and shows the new banner', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    let calls = 0;
    mockApi({
      'GET /api/access': () =>
        json(200, calls++ === 0 ? access({}) : access({ status: 'suspended', readOnly: true })),
      'POST /api/floors': () => json(403, errBody('access_suspended', 'x')),
    });
    render(
      <AccessProvider>
        <AccessBanner />
      </AccessProvider>,
    );
    await waitFor(() => expect(calls).toBe(1));
    expect(screen.queryByRole('region')).toBeNull();
    await expect(request('POST', '/api/floors', { body: {} })).rejects.toMatchObject({
      code: 'access_suspended',
    });
    expect((await screen.findByRole('region')).textContent).toContain('Доступ призупинено');
  });
});

describe('a refused option', () => {
  it('asks the access again, so the option list is fresh', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    let calls = 0;
    mockApi({
      'GET /api/access': () => {
        calls++;
        return json(200, access({}));
      },
      'GET /api/settings/queue': () => json(403, errBody('option_disabled', 'x')),
    });
    render(
      <AccessProvider>
        <AccessBanner />
      </AccessProvider>,
    );
    await waitFor(() => expect(calls).toBe(1));
    await expect(request('GET', '/api/settings/queue')).rejects.toMatchObject({
      code: 'option_disabled',
    });
    await waitFor(() => expect(calls).toBe(2));
  });
});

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
  startsAt: null,
  support: null,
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

  it('closed without a configured contact names the platform administrator', async () => {
    show(access({ status: 'closed', readOnly: true, endsAt: '2026-11-01T21:59:59.999Z' }));
    const text = (await screen.findByRole('region')).textContent!;
    expect(text).toContain('адміністратора платформи');
    expect(text).not.toContain('Контакти підтримки');
  });

  it('closed with a contact shows the email and the phone', async () => {
    show(
      access({
        status: 'closed',
        readOnly: true,
        endsAt: '2026-11-01T21:59:59.999Z',
        support: { email: 'help@example.org', phone: '+380 44 123 45 67' },
      }),
    );
    const text = (await screen.findByRole('region')).textContent!;
    expect(text).toContain('Контакти підтримки платформи: help@example.org, +380 44 123 45 67');
    expect(text).not.toContain('зверніться до адміністратора платформи');
  });

  it('closed with only a phone shows only the phone', async () => {
    show(access({ status: 'closed', readOnly: true, support: { phone: '0800 123 456' } }));
    const text = (await screen.findByRole('region')).textContent!;
    expect(text).toContain('Контакти підтримки платформи: 0800 123 456');
    expect(text).not.toContain('@');
  });

  it('an empty contact object counts as none', async () => {
    show(access({ status: 'closed', readOnly: true, support: {} }));
    const text = (await screen.findByRole('region')).textContent!;
    expect(text).toContain('адміністратора платформи');
    expect(text).not.toContain('Контакти підтримки');
  });

  it('not started after closed: view-only banner "Доступ почнеться DD.MM"', async () => {
    show(access({ status: 'active', readOnly: true, startsAt: '2026-12-14T22:00:00.000Z' }));
    const region = await screen.findByRole('region', { name: 'Статус доступу' });
    expect(region.textContent).toContain('Доступ почнеться 15.12');
    expect(region.textContent).toContain('лише для перегляду');
    expect(region.textContent).not.toContain('2026');
    expect(region.querySelector('[role="status"]')).not.toBeNull();
  });

  it('not started in another year: the year is shown', async () => {
    show(access({ status: 'active', readOnly: true, startsAt: '2027-02-28T22:00:00.000Z' }));
    expect((await screen.findByRole('region')).textContent).toContain(
      'Доступ почнеться 01.03.2027',
    );
  });

  it('a far date (2099) is shown with its year', async () => {
    show(access({ status: 'active', readOnly: true, startsAt: '2099-01-31T22:00:00.000Z' }));
    expect((await screen.findByRole('region')).textContent).toContain('01.02.2099');
  });

  it('an unreadable start date: the banner stays, without a date', async () => {
    show(access({ status: 'active', readOnly: true, startsAt: 'garbage' }));
    const text = (await screen.findByRole('region')).textContent!;
    expect(text).toContain('Доступ ще не розпочато');
    expect(text).not.toContain('Invalid');
  });

  it('a start date without the read-only flag shows nothing (the server decides)', async () => {
    show(access({ status: 'active', readOnly: false, startsAt: '2026-12-14T22:00:00.000Z' }));
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await Promise.resolve();
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('a closed notice wins over a stray start date', async () => {
    show(access({ status: 'closed', readOnly: true, startsAt: '2026-12-14T22:00:00.000Z' }));
    expect((await screen.findByRole('region')).textContent).toContain('Доступ закрито');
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

// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.js';
import { errBody, json, makeUser, mockApi } from '../../test/helpers.js';
import { minutesLeft } from './SupportBanner.js';

const NOW = new Date('2026-12-08T10:00:00.000Z');
const support = (expiresAt = '2026-12-08T10:30:00.000Z') => ({
  organizationName: 'Поліклініка № 1',
  by: 'ops@platform.example',
  expiresAt,
});

const base = (impersonation: unknown) => ({
  'GET /api/auth/me': () => json(200, { user: makeUser('owner'), impersonation }),
  'GET /api/floors': () => json(200, { items: [] }),
  'GET /api/doctors': () => json(200, { items: [] }),
  'GET /api/users': () => json(200, { items: [] }),
});

beforeEach(() => {
  window.history.replaceState(null, '', '/');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('minutesLeft', () => {
  it('rounds up and never goes below zero', () => {
    expect(minutesLeft('2026-12-08T10:30:00.000Z', NOW.getTime())).toBe(30);
    expect(minutesLeft('2026-12-08T10:00:01.000Z', NOW.getTime())).toBe(1);
    expect(minutesLeft('2026-12-08T09:00:00.000Z', NOW.getTime())).toBe(0);
    expect(minutesLeft('not a date', NOW.getTime())).toBe(0);
  });
});

describe('support banner', () => {
  it('is not shown in an ordinary session', async () => {
    mockApi(base(null));
    render(<App />);
    await screen.findByRole('navigation', { name: 'Розділи' });
    expect(screen.queryByText(/Режим підтримки/)).toBeNull();
  });

  it('names the clinic, the operator and the time left, as a status', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    mockApi(base(support()));
    render(<App />);
    const text = await screen.findByText(
      'Режим підтримки — ви в кабінеті Поліклініка № 1 як ops@platform.example',
    );
    expect(text.closest('[role="status"]')).not.toBeNull();
    expect(screen.getByText('Залишилось: 30 хв')).toBeTruthy();
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('counts the time down', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setInterval', 'clearInterval'] });
    mockApi(base(support()));
    render(<App />);
    await screen.findByText('Залишилось: 30 хв');
    await act(async () => {
      vi.setSystemTime(new Date('2026-12-08T10:10:00.000Z'));
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(screen.getByText('Залишилось: 20 хв')).toBeTruthy();
  });

  it('says the session is ending when the time is up', async () => {
    mockApi(base(support('2026-12-08T09:59:00.000Z')));
    render(<App />);
    expect(await screen.findByText('Сеанс підтримки завершується')).toBeTruthy();
  });

  it('asks the server again once when the time is up, so the bar disappears with the session', async () => {
    let calls = 0;
    const fetchMock = mockApi({
      ...base(null),
      'GET /api/auth/me': () => {
        calls += 1;
        return calls === 1
          ? json(200, {
              user: makeUser('owner'),
              impersonation: support('2026-12-08T09:57:00.000Z'),
            })
          : json(401, errBody('unauthorized', 'x'));
      },
    });
    render(<App />);
    await waitFor(() => expect(calls).toBe(2));
    await waitFor(() => expect(screen.queryByText('Сеанс підтримки завершується')).toBeNull());
    expect(screen.queryByText(/Режим підтримки/)).toBeNull();
    expect(fetchMock.mock.calls.filter(([u]) => u === '/api/auth/me')).toHaveLength(2);
  });

  it('does not loop when the server still says the session is alive', async () => {
    let calls = 0;
    mockApi({
      ...base(null),
      'GET /api/auth/me': () => {
        calls += 1;
        return json(200, {
          user: makeUser('owner'),
          impersonation: support('2026-12-08T09:56:00.000Z'),
        });
      },
    });
    render(<App />);
    await waitFor(() => expect(calls).toBe(2));
    await new Promise((r) => setTimeout(r, 150));
    expect(calls).toBe(2);
  });

  it('signs out: calls end and then shows the sign-in page', async () => {
    const fetchMock = mockApi({
      ...base(support('2099-01-01T00:00:00.000Z')),
      'POST /api/auth/impersonation/end': () => new Response(null, { status: 204 }),
    });
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Вийти з режиму підтримки' }));
    expect(await screen.findByRole('heading', { name: 'Вхід до адмін-панелі' })).toBeTruthy();
    expect(fetchMock.mock.calls.some(([u]) => u === '/api/auth/impersonation/end')).toBe(true);
    expect(screen.queryByText(/Режим підтримки/)).toBeNull();
  });

  it('stays and tells when the server did not confirm the end', async () => {
    mockApi({
      ...base(support('2099-01-01T00:00:00.000Z')),
      'POST /api/auth/impersonation/end': () => json(500, errBody('internal_error', 'x')),
    });
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Вийти з режиму підтримки' }));
    expect(
      await screen.findByText('Не вдалося вийти з режиму підтримки. Спробуйте ще раз.'),
    ).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Розділи' })).toBeTruthy();
  });

  it('keeps the forbidden actions focusable, aria-disabled and explained', async () => {
    mockApi(base(support('2099-01-01T00:00:00.000Z')));
    render(<App />);
    const own = await screen.findByRole('button', { name: 'Змінити пароль' });
    expect((own as HTMLButtonElement).disabled).toBe(false);
    expect(own.getAttribute('aria-disabled')).toBe('true');
    expect(own.getAttribute('title')).toBeNull();
    const hint = document.getElementById(own.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toBe('Недоступно в режимі підтримки');
    await userEvent.click(own);
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(screen.getByRole('navigation')).toBeTruthy());
  });

  it('is a labelled region that comes after the skip link in the tab order', async () => {
    mockApi(base(support('2099-01-01T00:00:00.000Z')));
    render(<App />);
    const region = await screen.findByRole('region', { name: 'Режим підтримки' });
    const skip = screen.getByRole('link', { name: /Перейти до вмісту/ });
    expect(skip.compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('navigation')).toBeTruthy());
  });

  it('shows the busy state with the visible label, not a stale aria-label', async () => {
    mockApi({
      ...base(support('2099-01-01T00:00:00.000Z')),
      'POST /api/auth/impersonation/end': () => new Promise<Response>(() => undefined),
    });
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Вийти з режиму підтримки' }));
    const busy = await screen.findByRole('button', { name: 'Виходимо…' });
    expect(busy.getAttribute('aria-disabled')).toBe('true');
    expect(busy.hasAttribute('aria-label')).toBe(false);
  });
});

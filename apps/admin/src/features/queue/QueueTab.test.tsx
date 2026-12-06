// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { QueueCheckView, QueueSettingsView, QueueStatusView } from '@medtablo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errBody, json } from '../../test/helpers.js';
import { QueueCheckPanel } from './QueueCheckPanel.js';
import { QueueSettingsForm } from './QueueSettingsForm.js';
import { QueueStatusPanel } from './QueueStatusPanel.js';

let stored: QueueSettingsView;
let status: QueueStatusView;
let check: () => Response;
let puts: Record<string, unknown>[];
let failPut: (() => Response) | null;

const okStatus = (over: Partial<QueueStatusView> = {}): QueueStatusView => ({
  status: 'ok',
  consecutiveErrors: 0,
  lastError: null,
  lastSuccessAt: '2026-12-06T10:00:00.000Z',
  nextAttemptAt: '2026-12-06T10:00:10.000Z',
  callsCount: 2,
  skipped: 0,
  serverTime: '2026-12-06T10:00:01.000Z',
  ...over,
});

beforeEach(() => {
  stored = {
    enabled: false,
    url: '',
    intervalSec: 10,
    listField: '',
    ticketField: 'ticket',
    cabinetField: 'cabinet',
    keySet: false,
  };
  status = okStatus();
  puts = [];
  failPut = null;
  check = () =>
    json(200, {
      ok: true,
      durationMs: 12,
      httpStatus: 200,
      error: null,
      rawCount: 1,
      skipped: 0,
      fieldsSeen: ['ticket'],
      calls: [],
    });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (url === '/api/settings/queue' && method === 'GET') return json(200, stored);
      if (url === '/api/settings/queue' && method === 'PUT') {
        const b = JSON.parse(init!.body as string) as Record<string, unknown>;
        puts.push(b);
        if (failPut) return failPut();
        const { apiKey, clearKey, ...rest } = b;
        stored = {
          ...(rest as Omit<QueueSettingsView, 'keySet'>),
          keySet: apiKey ? true : clearKey ? false : stored.keySet,
        };
        return json(200, stored);
      }
      if (url === '/api/settings/queue/status') return json(200, status);
      if (url === '/api/settings/queue/check' && method === 'POST') return check();
      throw new Error(`Unmocked ${method} ${url}`);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('QueueSettingsForm', () => {
  it('shows the stored values and never a key', async () => {
    stored = {
      ...stored,
      enabled: true,
      url: 'https://q.example.ua/calls',
      intervalSec: 20,
      listField: 'data.calls',
      keySet: true,
    };
    render(<QueueSettingsForm canEdit />);
    expect(((await screen.findByLabelText('Адреса API черги')) as HTMLInputElement).value).toBe(
      'https://q.example.ua/calls',
    );
    expect((screen.getByLabelText('Інтервал опитування, секунд') as HTMLInputElement).value).toBe(
      '20',
    );
    expect((screen.getByLabelText('Поле зі списком викликів') as HTMLInputElement).value).toBe(
      'data.calls',
    );
    expect(screen.getByText('Ключ заданий. Щоб замінити, введіть новий.')).toBeTruthy();
    const key = screen.getByLabelText('Ключ доступу (Bearer)') as HTMLInputElement;
    expect(key.type).toBe('password');
    expect(key.value).toBe('');
  });

  it('saves; the key is sent only when typed, and the field is emptied afterwards', async () => {
    render(<QueueSettingsForm canEdit />);
    const url = await screen.findByLabelText('Адреса API черги');
    await userEvent.type(url, 'https://q.example.ua/calls');
    await userEvent.click(screen.getByLabelText('Показувати виклики з системи черги на табло'));
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toEqual({
      enabled: true,
      url: 'https://q.example.ua/calls',
      intervalSec: 10,
      listField: '',
      ticketField: 'ticket',
      cabinetField: 'cabinet',
    });
    expect(puts[0]).not.toHaveProperty('apiKey');

    const key = screen.getByLabelText('Ключ доступу (Bearer)') as HTMLInputElement;
    await userEvent.type(key, 'my-secret-key-123');
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }));
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1]).toMatchObject({ apiKey: 'my-secret-key-123' });
    await waitFor(() => expect(key.value).toBe(''));
    expect(await screen.findByText('Ключ заданий. Щоб замінити, введіть новий.')).toBeTruthy();
    expect(document.body.textContent).not.toContain('my-secret-key-123');
  });

  it('can delete the stored key', async () => {
    stored = { ...stored, keySet: true };
    render(<QueueSettingsForm canEdit />);
    await userEvent.click(await screen.findByLabelText('Видалити збережений ключ'));
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }));
    await waitFor(() => expect(puts[0]).toMatchObject({ clearKey: true }));
    expect(await screen.findByText('Ключ не заданий.')).toBeTruthy();
  });

  it('validates before sending: interval, paths, key, address', async () => {
    render(<QueueSettingsForm canEdit />);
    const interval = await screen.findByLabelText('Інтервал опитування, секунд');
    await userEvent.clear(interval);
    await userEvent.type(interval, '3');
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }));
    expect(await screen.findByText('Інтервал — ціле число від 5 до 30')).toBeTruthy();
    expect(document.activeElement).toBe(interval);
    await userEvent.clear(interval);
    await userEvent.type(interval, '10');
    const list = screen.getByLabelText('Поле зі списком викликів');
    await userEvent.type(list, '__proto__');
    await userEvent.type(screen.getByLabelText('Ключ доступу (Bearer)'), 'short');
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }));
    expect(await screen.findByText('Некоректний шлях до поля')).toBeTruthy();
    expect(screen.getByText(/Ключ: від 8 до 512/)).toBeTruthy();
    expect(puts).toHaveLength(0);
  });

  it('enabling without an address is refused locally', async () => {
    render(<QueueSettingsForm canEdit />);
    await userEvent.click(
      await screen.findByLabelText('Показувати виклики з системи черги на табло'),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }));
    expect(await screen.findByText(/Некоректна адреса/)).toBeTruthy();
    expect(puts).toHaveLength(0);
  });

  it('shows the server refusal of an address next to the field', async () => {
    failPut = () => json(400, errBody('queue_url_not_allowed', 'Ця адреса не дозволена'));
    render(<QueueSettingsForm canEdit />);
    await userEvent.type(await screen.findByLabelText('Адреса API черги'), 'http://10.0.0.1/x');
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }));
    expect(await screen.findByText('Ця адреса не дозволена')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText('Адреса API черги'));
  });

  it('reports unsaved changes to its parent', async () => {
    const seen: boolean[] = [];
    render(<QueueSettingsForm canEdit onDirtyChange={(d) => seen.push(d)} />);
    const url = await screen.findByLabelText('Адреса API черги');
    await waitFor(() => expect(seen.at(-1)).toBe(false));
    await userEvent.type(url, 'h');
    await waitFor(() => expect(seen.at(-1)).toBe(true));
    await userEvent.clear(url);
    await waitFor(() => expect(seen.at(-1)).toBe(false));
  });

  it('is read-only for a non-admin: no key field, no save button', async () => {
    stored = { ...stored, url: 'https://q.example.ua/calls', keySet: true };
    render(<QueueSettingsForm canEdit={false} />);
    const url = (await screen.findByLabelText('Адреса API черги')) as HTMLInputElement;
    expect(url.readOnly).toBe(true);
    expect(screen.queryByRole('button', { name: 'Зберегти' })).toBeNull();
    expect(screen.queryByLabelText('Ключ доступу (Bearer)')).toBeNull();
    expect(screen.getByText('Ключ заданий. Щоб замінити, введіть новий.')).toBeTruthy();
    expect(screen.getByRole('note').textContent).toContain('лише адміністратор');
  });
});

describe('QueueStatusPanel', () => {
  it('shows status, count and the last error as text', async () => {
    status = okStatus({
      status: 'down',
      consecutiveErrors: 3,
      callsCount: 0,
      lastError: { kind: 'unauthorized', httpStatus: 401, at: '2026-12-06T10:00:00.000Z' },
    });
    render(<QueueStatusPanel />);
    expect(await screen.findByText(/Немає даних: табло не показує виклики/)).toBeTruthy();
    expect(screen.getByText(/Система черги відхилила ключ \(401\)/)).toBeTruthy();
  });
  it('shows "off"', async () => {
    status = okStatus({ status: 'off', lastSuccessAt: null, nextAttemptAt: null, callsCount: 0 });
    render(<QueueStatusPanel />);
    expect(await screen.findByText('Вимкнено')).toBeTruthy();
  });
});

describe('QueueCheckPanel', () => {
  it('«Перевірити зараз» shows what came, as plain text', async () => {
    check = () =>
      json(200, {
        ok: true,
        durationMs: 40,
        httpStatus: 200,
        error: null,
        rawCount: 3,
        skipped: 1,
        fieldsSeen: ['ticket', 'cabinet'],
        calls: [{ ticket: '<img src=x onerror=alert(1)>', cabinet: '3' }],
      } satisfies QueueCheckView);
    render(<QueueCheckPanel canEdit />);
    await userEvent.click(screen.getByRole('button', { name: 'Перевірити зараз' }));
    const table = await screen.findByRole('table');
    expect(within(table).getByText('<img src=x onerror=alert(1)>')).toBeTruthy();
    expect(table.querySelector('img')).toBeNull();
    expect(screen.getByText('ticket, cabinet')).toBeTruthy();
    expect(screen.getByText('Відповідь отримано')).toBeTruthy();
  });
  it('shows an error kind, not upstream text', async () => {
    check = () =>
      json(200, {
        ok: false,
        durationMs: 5,
        httpStatus: 429,
        error: { kind: 'rate_limited', retryAfterSec: 7 },
        rawCount: 0,
        skipped: 0,
        fieldsSeen: [],
        calls: [],
      });
    render(<QueueCheckPanel canEdit />);
    await userEvent.click(screen.getByRole('button', { name: 'Перевірити зараз' }));
    expect(await screen.findByText(/Перевірка не вдалася: Система черги обмежила/)).toBeTruthy();
  });
  it('shows the server refusal (rate limit of the check itself)', async () => {
    check = () =>
      json(429, errBody('queue_check_rate_limit', 'Перевірку можна повторити через 3 с'));
    render(<QueueCheckPanel canEdit />);
    await userEvent.click(screen.getByRole('button', { name: 'Перевірити зараз' }));
    expect(await screen.findByText(/Перевірку можна повторити через 3 с/)).toBeTruthy();
  });
  it('warns that the check uses the saved settings when the form has unsaved changes', () => {
    const { rerender } = render(<QueueCheckPanel canEdit unsaved={false} />);
    expect(screen.queryByText(/Є незбережені зміни/)).toBeNull();
    rerender(<QueueCheckPanel canEdit unsaved />);
    expect(
      screen.getByText('Є незбережені зміни: перевірка йде за збереженими налаштуваннями.'),
    ).toBeTruthy();
  });
  it('a non-admin has no button', () => {
    render(<QueueCheckPanel canEdit={false} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

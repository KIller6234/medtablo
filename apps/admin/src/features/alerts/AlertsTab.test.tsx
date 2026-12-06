// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AlertSettingsView, AlertStatusView } from '@medtablo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errBody, json } from '../../test/helpers.js';
import { AlertSettingsForm } from './AlertSettingsForm.js';
import { AlertStatusPanel } from './AlertStatusPanel.js';

let stored: AlertSettingsView;
let status: AlertStatusView;
let puts: unknown[];
let failPut: (() => Response) | null;

const okStatus = (over: Partial<AlertStatusView> = {}): AlertStatusView => ({
  status: 'ok',
  hasData: true,
  hromadaFresh: null,
  consecutiveErrors: 0,
  lastError: null,
  lastSuccessAt: '2026-12-06T10:00:00.000Z',
  nextAttemptAt: '2026-12-06T10:00:30.000Z',
  level: 'none',
  source: 'api',
  ...over,
});

beforeEach(() => {
  stored = {
    oblast: null,
    hromadaUid: null,
    partialAsYellow: true,
    siren: true,
    showMap: true,
  };
  status = okStatus();
  puts = [];
  failPut = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (url === '/api/settings/alerts' && method === 'GET') return json(200, stored);
      if (url === '/api/settings/alerts' && method === 'PUT') {
        puts.push(JSON.parse(init!.body as string));
        if (failPut) return failPut();
        const b = JSON.parse(init!.body as string) as AlertSettingsView;
        stored = { ...b, hromadaUid: b.hromadaUid || null };
        return json(200, stored);
      }
      if (url === '/api/settings/alerts/status') return json(200, status);
      throw new Error(`Unmocked ${method} ${url}`);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('AlertSettingsForm', () => {
  it('lists 27 regions plus "not chosen" and shows the stored values', async () => {
    stored = {
      oblast: 21,
      hromadaUid: '4321',
      partialAsYellow: false,
      siren: false,
      showMap: false,
    };
    render(<AlertSettingsForm canEdit />);
    const select = (await screen.findByLabelText('Область')) as HTMLSelectElement;
    expect(select.options).toHaveLength(28);
    expect(select.value).toBe('21');
    expect(select.selectedOptions[0]?.textContent).toBe('Харківська');
    expect((screen.getByLabelText(/Код громади/) as HTMLInputElement).value).toBe('4321');
    expect((screen.getByLabelText(/Часткову тривогу/) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText(/Сирена/) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText('Показувати карту на табло') as HTMLInputElement).checked).toBe(
      false,
    );
  });

  it('saves region, hromada, partial and siren, then confirms', async () => {
    const user = userEvent.setup();
    render(<AlertSettingsForm canEdit />);
    await user.selectOptions(await screen.findByLabelText('Область'), 'Львівська');
    await user.type(screen.getByLabelText(/Код громади/), '777');
    await user.click(screen.getByLabelText(/Часткову тривогу/));
    await user.click(screen.getByLabelText(/Сирена/));
    await user.click(screen.getByLabelText('Показувати карту на табло'));
    await user.click(screen.getByRole('button', { name: 'Зберегти' }));
    await waitFor(() =>
      expect(puts).toEqual([
        { oblast: 13, hromadaUid: '777', partialAsYellow: false, siren: false, showMap: false },
      ]),
    );
    expect(await screen.findByText(/Збережено/)).toBeTruthy();
    expect(screen.getByText('Змін немає')).toBeTruthy();
  });

  it('refuses a bad hromada code locally, with a message, focus and no request', async () => {
    const user = userEvent.setup();
    render(<AlertSettingsForm canEdit />);
    await user.type(await screen.findByLabelText(/Код громади/), '12a');
    await user.click(screen.getByRole('button', { name: 'Зберегти' }));
    const input = screen.getByLabelText(/Код громади/);
    expect(await screen.findByText(/лише цифри, до 8/)).toBeTruthy();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(input);
    expect(puts).toEqual([]);
  });

  it('does not send a save without changes', async () => {
    const user = userEvent.setup();
    render(<AlertSettingsForm canEdit />);
    await screen.findByLabelText('Область');
    const save = screen.getByRole('button', { name: 'Зберегти' });
    expect(save.getAttribute('aria-disabled')).toBe('true');
    await user.click(save);
    expect(puts).toEqual([]);
  });

  it('shows a non-uid server error as a save error', async () => {
    failPut = () => json(409, errBody('write_conflict', 'Дані змінилися одночасно.'));
    const user = userEvent.setup();
    render(<AlertSettingsForm canEdit />);
    await user.type(await screen.findByLabelText(/Код громади/), '5');
    await user.click(screen.getByRole('button', { name: 'Зберегти' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /Не вдалося зберегти.*одночасно/,
    );
  });

  it('a hromada limit error goes to the uid field and takes focus', async () => {
    failPut = () => json(409, errBody('hromada_limit', 'Досягнуто ліміт громад.'));
    const user = userEvent.setup();
    render(<AlertSettingsForm canEdit />);
    const input = await screen.findByLabelText(/Код громади/);
    await user.type(input, '5');
    await user.click(screen.getByRole('button', { name: 'Зберегти' }));
    expect(await screen.findByText('Досягнуто ліміт громад.')).toBeTruthy();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(input);
  });

  it('read-only for other roles: controls are locked, no save button', async () => {
    render(<AlertSettingsForm canEdit={false} />);
    const select = (await screen.findByLabelText('Область')) as HTMLSelectElement;
    expect(select.disabled).toBe(true);
    expect((screen.getByLabelText(/Сирена/) as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Зберегти' })).toBeNull();
    expect(screen.getByRole('note').textContent).toMatch(/лише адміністратор/);
  });

  it('shows a load error with a retry', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json(500, errBody('internal', 'Помилка сервера'))),
    );
    render(<AlertSettingsForm canEdit />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/Не вдалося завантажити/);
    expect(screen.getByRole('button', { name: 'Спробувати ще раз' })).toBeTruthy();
  });
});

describe('AlertStatusPanel', () => {
  const dd = (name: string) => {
    const dt = screen.getByText(name, { selector: 'dt' });
    return (dt.nextElementSibling as HTMLElement).textContent ?? '';
  };

  it('shows a working service with its level', async () => {
    status = okStatus({ level: 'red', source: 'test' });
    render(<AlertStatusPanel />);
    await screen.findByText('Працює');
    expect(dd('Зараз на табло')).toBe('Червоний рівень небезпеки (тест)');
    expect(dd('Остання помилка')).toBe('—');
  });

  it.each([
    ['unauthorized', 'Невірний токен alerts.in.ua'],
    ['timeout', 'не відповів вчасно'],
    ['network', 'Немає з’єднання'],
    ['bad_response', 'незрозумілу відповідь'],
    ['rate_limited', 'обмежив кількість запитів'],
    ['http_error', 'повернув помилку'],
  ] as const)('maps the error kind %s to Ukrainian text', async (kind, text) => {
    status = okStatus({
      status: 'no_data',
      lastError: { kind, scope: 'oblasts', at: '2026-12-06T10:00:00.000Z' },
    });
    render(<AlertStatusPanel />);
    await screen.findByText(/Немає даних: карта показує/);
    expect(dd('Остання помилка')).toContain(text);
  });

  it('tells when the configured hromada has no trusted answer', async () => {
    status = okStatus({ hromadaFresh: false });
    render(<AlertStatusPanel />);
    expect(await screen.findByText(/діє статус області/)).toBeTruthy();
  });

  it('no token is its own state, not an error list', async () => {
    status = okStatus({
      status: 'no_token',
      hasData: false,
      lastSuccessAt: null,
      nextAttemptAt: null,
    });
    render(<AlertStatusPanel />);
    expect(await screen.findByText('Токен alerts.in.ua не налаштовано')).toBeTruthy();
    expect(dd('Остання успішна відповідь')).toBe('ще не було');
  });

  it('announces the refresh result in a live region', async () => {
    const user = userEvent.setup();
    render(<AlertStatusPanel />);
    await screen.findByText('Працює');
    await user.click(screen.getByRole('button', { name: 'Оновити стан' }));
    expect(await screen.findByText('Стан оновлено')).toBeTruthy();
  });

  it('refresh button reads the status again', async () => {
    const user = userEvent.setup();
    render(<AlertStatusPanel />);
    await screen.findByText('Працює');
    status = okStatus({ status: 'degraded' });
    await user.click(screen.getByRole('button', { name: 'Оновити стан' }));
    const region = screen.getByRole('region', { name: 'Стан зв’язку з alerts.in.ua' });
    expect(await within(region).findByText(/Тимчасові збої/)).toBeTruthy();
  });
});

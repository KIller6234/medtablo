// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AlertRegionOption, AlertSettingsView, AlertStatusView } from '@medtablo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errBody, json } from '../../test/helpers.js';
import { AlertSettingsForm } from './AlertSettingsForm.js';
import { AlertStatusPanel } from './AlertStatusPanel.js';

let stored: AlertSettingsView;
let status: AlertStatusView;
let puts: unknown[];
let regionUrls: string[];
const LIST: AlertRegionOption[] = [
  { id: '122', name: 'Чугуївський район', type: 'District' },
  { id: '124', name: 'Харківський район', type: 'District' },
  { id: '125', name: 'Куп’янський район', type: 'District' },
  { id: '1313', name: 'Вовчанська територіальна громада', type: 'Community', districtId: '122' },
  { id: '1293', name: 'м. Харків та Харківська територіальна громада', type: 'Community' },
];
let failPut: (() => Response) | null;

const okStatus = (over: Partial<AlertStatusView> = {}): AlertStatusView => ({
  status: 'ok',
  hasData: true,
  consecutiveErrors: 0,
  lastError: null,
  lastSuccessAt: '2026-12-06T10:00:00.000Z',
  nextAttemptAt: '2026-12-06T10:00:30.000Z',
  effectiveIntervalSec: 30,
  unknownRegions: 0,
  ignoredTypes: {},
  snapshotAgeSec: 5,
  level: 'none',
  source: 'api',
  ...over,
});

beforeEach(() => {
  stored = {
    oblast: null,
    regionId: null,
    partialAsYellow: true,
    siren: true,
    sirenSeconds: 30,
    showMap: true,
  };
  status = okStatus();
  puts = [];
  regionUrls = [];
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
        stored = { ...b, regionId: b.regionId || null };
        return json(200, stored);
      }
      if (url === '/api/settings/alerts/status') return json(200, status);
      if (url.startsWith('/api/alerts/regions?oblast=')) {
        regionUrls.push(url);
        return json(200, url.endsWith('=21') ? LIST : []);
      }
      throw new Error(`Unmocked ${method} ${url}`);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('AlertSettingsForm', () => {
  it('lists 27 oblasts plus "not chosen" and shows the stored values', async () => {
    stored = {
      oblast: 21,
      regionId: '124',
      partialAsYellow: false,
      siren: false,
      sirenSeconds: 45,
      showMap: false,
    };
    render(<AlertSettingsForm canEdit />);
    const select = (await screen.findByLabelText('Область')) as HTMLSelectElement;
    expect(select.options).toHaveLength(28);
    expect(select.value).toBe('21');
    expect(select.selectedOptions[0]?.textContent).toBe('Харківська');
    const region = (await screen.findByLabelText(/Район або громада/)) as HTMLSelectElement;
    expect(region.value).toBe('124');
    expect((screen.getByLabelText(/Часткову тривогу/) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText(/Сирена на табло/) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText(/Тривалість сирени/) as HTMLInputElement).value).toBe('45');
    expect((screen.getByLabelText('Показувати карту на табло') as HTMLInputElement).checked).toBe(
      false,
    );
  });

  it('no oblast: no region fields and no request for the list', async () => {
    render(<AlertSettingsForm canEdit />);
    await screen.findByLabelText('Область');
    expect(screen.queryByLabelText(/Район або громада/)).toBeNull();
    expect(regionUrls).toEqual([]);
  });

  it('lists the whole oblast first, districts, then communities with their district', async () => {
    const user = userEvent.setup();
    render(<AlertSettingsForm canEdit />);
    await user.selectOptions(await screen.findByLabelText('Область'), 'Харківська');
    const region = (await screen.findByLabelText(/Район або громада/)) as HTMLSelectElement;
    expect(regionUrls).toEqual(['/api/alerts/regions?oblast=21']);
    expect([...region.options].map((o) => o.textContent)).toEqual([
      'Уся область',
      'Чугуївський район',
      'Харківський район',
      'Куп’янський район',
      'Вовчанська територіальна громада (Чугуївський район)',
      'м. Харків та Харківська територіальна громада',
    ]);
  });

  it('the search narrows the list by name; the selection stays; nothing found says so', async () => {
    const user = userEvent.setup();
    render(<AlertSettingsForm canEdit />);
    await user.selectOptions(await screen.findByLabelText('Область'), 'Харківська');
    const region = (await screen.findByLabelText(/Район або громада/)) as HTMLSelectElement;
    await user.selectOptions(region, '124');
    await user.type(screen.getByLabelText(/Пошук району/), 'вовч');
    expect([...region.options].map((o) => o.value)).toEqual(['', '124', '1313']);
    await user.clear(screen.getByLabelText(/Пошук району/));
    await user.type(screen.getByLabelText(/Пошук району/), 'ыыы');
    expect(screen.getByText('Нічого не знайдено')).toBeTruthy();
  });

  it.each(["'", '’', 'ʼ'])(
    'the search treats every kind of apostrophe alike (%s typed)',
    async (apostrophe) => {
      const user = userEvent.setup();
      render(<AlertSettingsForm canEdit />);
      await user.selectOptions(await screen.findByLabelText('Область'), 'Харківська');
      const region = (await screen.findByLabelText(/Район або громада/)) as HTMLSelectElement;
      await user.type(screen.getByLabelText(/Пошук району/), `куп${apostrophe}ян`);
      expect([...region.options].map((o) => o.textContent).join()).toMatch(/Куп.янськ/);
    },
  );

  it('changing the oblast clears the selected district or community', async () => {
    const user = userEvent.setup();
    stored = { ...stored, oblast: 21, regionId: '124' };
    render(<AlertSettingsForm canEdit />);
    await screen.findByLabelText(/Район або громада/);
    await user.selectOptions(screen.getByLabelText('Область'), 'Львівська');
    await user.click(screen.getByRole('button', { name: 'Зберегти' }));
    await waitFor(() =>
      expect(puts).toEqual([
        {
          oblast: 13,
          regionId: null,
          partialAsYellow: true,
          siren: true,
          sirenSeconds: 30,
          showMap: true,
        },
      ]),
    );
  });

  it('saves region, partial and siren, then confirms', async () => {
    const user = userEvent.setup();
    render(<AlertSettingsForm canEdit />);
    await user.selectOptions(await screen.findByLabelText('Область'), 'Харківська');
    await user.selectOptions(await screen.findByLabelText(/Район або громада/), '1313');
    await user.click(screen.getByLabelText(/Часткову тривогу/));
    await user.click(screen.getByLabelText(/Сирена на табло/));
    await user.click(screen.getByLabelText('Показувати карту на табло'));
    await user.click(screen.getByRole('button', { name: 'Зберегти' }));
    await waitFor(() =>
      expect(puts).toEqual([
        {
          oblast: 21,
          regionId: '1313',
          partialAsYellow: false,
          siren: false,
          sirenSeconds: 30,
          showMap: false,
        },
      ]),
    );
    expect(await screen.findByText(/Збережено/)).toBeTruthy();
    expect(screen.getByText('Змін немає')).toBeTruthy();
  });

  it('the siren length: shown with its hint, saved as typed, 30 by default', async () => {
    const user = userEvent.setup();
    render(<AlertSettingsForm canEdit />);
    const input = (await screen.findByLabelText(/Тривалість сирени/)) as HTMLInputElement;
    expect(input.value).toBe('30');
    expect(screen.getByText(/Від 10 до 60 секунд, типово 30/)).toBeTruthy();
    await user.clear(input);
    await user.type(input, '45');
    await user.click(screen.getByRole('button', { name: 'Зберегти' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toMatchObject({ sirenSeconds: 45 });
    expect(stored.sirenSeconds).toBe(45);
  });

  it.each(['9', '61', '', '12.5'])(
    'a siren length of %j is refused locally with a message, focus and no request',
    async (v) => {
      const user = userEvent.setup();
      render(<AlertSettingsForm canEdit />);
      const input = (await screen.findByLabelText(/Тривалість сирени/)) as HTMLInputElement;
      await user.clear(input);
      if (v) await user.type(input, v);
      await user.click(screen.getByRole('button', { name: 'Зберегти' }));
      expect(await screen.findByText(/ціле число секунд від 10 до 60/)).toBeTruthy();
      expect(input.getAttribute('aria-invalid')).toBe('true');
      expect(document.activeElement).toBe(input);
      expect(puts).toEqual([]);
    },
  );

  it('Sevastopol and Crimea say the source gives no data and show no list', async () => {
    const user = userEvent.setup();
    render(<AlertSettingsForm canEdit />);
    await user.selectOptions(await screen.findByLabelText('Область'), 'м. Севастополь');
    expect(await screen.findByText(/джерело не надає даних/)).toBeTruthy();
    expect(screen.queryByLabelText(/Район або громада/)).toBeNull();
  });

  it('an oblast without districts (Kyiv city) says the oblast alert is used', async () => {
    const user = userEvent.setup();
    render(<AlertSettingsForm canEdit />);
    await user.selectOptions(await screen.findByLabelText('Область'), 'м. Київ');
    expect(await screen.findByText(/немає окремого списку/)).toBeTruthy();
  });

  it('a failing list load shows an error with a retry, the rest of the form still works', async () => {
    const orig = (globalThis.fetch as ReturnType<typeof vi.fn>).getMockImplementation() as (
      url: string,
      init?: RequestInit,
    ) => Promise<Response>;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) =>
        url.startsWith('/api/alerts/regions')
          ? json(500, errBody('internal', 'Помилка сервера'))
          : orig(url, init),
      ),
    );
    const user = userEvent.setup();
    render(<AlertSettingsForm canEdit />);
    await user.selectOptions(await screen.findByLabelText('Область'), 'Харківська');
    expect((await screen.findByRole('alert')).textContent).toMatch(/список районів і громад/);
    expect(screen.getByRole('button', { name: 'Спробувати ще раз' })).toBeTruthy();
    expect(screen.getByLabelText(/Сирена на табло/)).toBeTruthy();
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

  it('shows a generic server error as a save error', async () => {
    failPut = () => json(409, errBody('write_conflict', 'Дані змінилися одночасно.'));
    const user = userEvent.setup();
    render(<AlertSettingsForm canEdit />);
    await user.selectOptions(await screen.findByLabelText('Область'), 'Львівська');
    await user.click(screen.getByRole('button', { name: 'Зберегти' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /Не вдалося зберегти.*одночасно/,
    );
  });

  it('a region_invalid error goes to the region field and takes focus', async () => {
    failPut = () => json(422, errBody('region_invalid', 'Район не належить області.'));
    const user = userEvent.setup();
    render(<AlertSettingsForm canEdit />);
    await user.selectOptions(await screen.findByLabelText('Область'), 'Харківська');
    const region = await screen.findByLabelText(/Район або громада/);
    await user.selectOptions(region, '124');
    await user.click(screen.getByRole('button', { name: 'Зберегти' }));
    expect(await screen.findByText('Район не належить області.')).toBeTruthy();
    expect(region.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(region);
  });

  it('read-only for other roles: controls are locked, no save button', async () => {
    render(<AlertSettingsForm canEdit={false} />);
    const select = (await screen.findByLabelText('Область')) as HTMLSelectElement;
    expect(select.disabled).toBe(true);
    expect((screen.getByLabelText(/Сирена на табло/) as HTMLInputElement).disabled).toBe(true);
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
    ['auth', 'Невірний ключ Ukraine Alarm'],
    ['timeout', 'не відповів вчасно'],
    ['network', 'Немає з’єднання'],
    ['bad_response', 'незрозумілу відповідь'],
    ['rate_limit', 'обмежив кількість запитів'],
    ['upstream', 'повернув помилку'],
  ] as const)('maps the error kind %s to Ukrainian text', async (kind, text) => {
    status = okStatus({
      status: 'no_data',
      lastError: { kind, at: '2026-12-06T10:00:00.000Z' },
    });
    render(<AlertStatusPanel />);
    await screen.findByText(/Немає даних: карта показує/);
    expect(dd('Остання помилка')).toContain(text);
  });

  it('shows the interval, the age of the data, unknown regions and ignored types', async () => {
    status = okStatus({
      effectiveIntervalSec: 60,
      snapshotAgeSec: 12,
      unknownRegions: 2,
      ignoredTypes: { ARTILLERY: 3 },
    });
    render(<AlertStatusPanel />);
    await screen.findByText('Працює');
    expect(dd('Інтервал опитування')).toBe('кожні 60 с');
    expect(dd('Вік даних')).toBe('12 с');
    expect(dd('Невідомі регіони у відповіді')).toMatch(/2 шт/);
    expect(dd('Інші типи тривог (не показуються)')).toBe('ARTILLERY: 3');
  });

  it('hides the extra lines when there is nothing to say', async () => {
    status = okStatus({ effectiveIntervalSec: null, snapshotAgeSec: null });
    render(<AlertStatusPanel />);
    await screen.findByText('Працює');
    expect(screen.queryByText('Інтервал опитування')).toBeNull();
    expect(screen.queryByText('Невідомі регіони у відповіді')).toBeNull();
  });

  it('no token is its own state, not an error list', async () => {
    status = okStatus({
      status: 'no_token',
      hasData: false,
      lastSuccessAt: null,
      nextAttemptAt: null,
    });
    render(<AlertStatusPanel />);
    expect(await screen.findByText('Ключ Ukraine Alarm не налаштовано')).toBeTruthy();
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
    const region = screen.getByRole('region', { name: 'Стан зв’язку з Ukraine Alarm' });
    expect(await within(region).findByText(/Тимчасові збої/)).toBeTruthy();
  });
});

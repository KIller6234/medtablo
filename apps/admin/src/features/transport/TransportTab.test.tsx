// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errBody, json, mockApi } from '../../test/helpers.js';
import { TransportPanel } from './TransportTab.js';

const overview = {
  branchId: 'b1',
  stops: [{ id: 's1', name: 'Автовокзал', platforms: 6, sortOrder: 0, translations: {} }],
  routes: [
    {
      id: 'r1',
      name: '101',
      carrier: 'Захід-Транс',
      kind: 'bus',
      destination: 'Київ',
      sortOrder: 0,
      translations: {},
    },
  ],
  settings: { pageSize: 10, soonMin: 10, horizonHours: 6, groupBy: 'time' },
  customFields: [],
  limits: { departures: 10000, stops: 200, routes: 500, importRows: 10000 },
};
const departure = {
  id: 'd1',
  routeId: 'r1',
  routeName: '101',
  carrier: 'Захід-Транс',
  kind: 'bus',
  destination: 'Київ',
  stopId: 's1',
  stopName: 'Автовокзал',
  platform: '2',
  days: 31,
  date: null,
  time: '12:30',
  arrive: '',
  status: 'scheduled',
  delayMin: null,
  note: '',
  extra: {},
};
const LIST = 'GET /api/transport/departures';

afterEach(() => vi.unstubAllGlobals());

describe('transport cabinet', () => {
  it('lists routes and creates one with a kind and a carrier', async () => {
    const fetchMock = mockApi({
      'GET /api/transport/overview': () => json(200, overview),
      'POST /api/transport/routes': () => json(201, { ...overview.routes[0], id: 'r2' }),
    });
    render(<TransportPanel role="admin" />);
    expect(await screen.findByText('Захід-Транс')).toBeTruthy();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Номер або назва'), '7');
    await user.selectOptions(screen.getByLabelText('Вид транспорту'), 'tram');
    await user.type(screen.getByLabelText('Перевізник'), 'Міськелектро');
    await user.click(screen.getByRole('button', { name: 'Додати маршрут' }));
    await waitFor(() => {
      const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
      expect(post?.[0]).toBe('/api/transport/routes');
      expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({
        name: '7',
        kind: 'tram',
        carrier: 'Міськелектро',
      });
    });
  });

  it('hides every write control for a viewer, including the fields tab', async () => {
    mockApi({ 'GET /api/transport/overview': () => json(200, overview) });
    render(<TransportPanel role="viewer" />);
    expect(await screen.findByText('Захід-Транс')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Додати маршрут' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Поля' })).toBeNull();
    expect(screen.getByText('У вас права лише на перегляд.')).toBeTruthy();
  });

  it('shows a notice when the product is not available', async () => {
    mockApi({
      'GET /api/transport/overview': () =>
        json(403, { error: { code: 'product_not_available', message: 'x' } }),
    });
    render(<TransportPanel role="admin" />);
    expect((await screen.findByRole('alert')).textContent).toContain('недоступний');
  });

  it('a refused stop name sits at the input: invalid, described, focused', async () => {
    mockApi({
      'GET /api/transport/overview': () => json(200, overview),
      'POST /api/transport/stops': () =>
        json(409, errBody('stop_exists', 'Зупинка з такою назвою вже є')),
    });
    render(<TransportPanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Зупинки' }));
    const input = await screen.findByLabelText('Назва');
    await user.type(input, 'автовокзал');
    await user.click(screen.getByRole('button', { name: 'Додати зупинку' }));
    await waitFor(() => expect(input.getAttribute('aria-invalid')).toBe('true'));
    expect(document.activeElement).toBe(input);
  });
});

describe('transport cabinet: departures', () => {
  const open = async (role: 'admin' | 'viewer' = 'admin') => {
    render(<TransportPanel role={role} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Розклад' }));
    return user;
  };

  it('lists departures with the days and names the row in its actions', async () => {
    mockApi({
      'GET /api/transport/overview': () => json(200, overview),
      [LIST]: () => json(200, { items: [departure], truncated: false }),
    });
    await open();
    expect(await screen.findByText('Показано відправлень: 1')).toBeTruthy();
    expect(screen.getByText('Пн–Пт')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Видалити відправлення 101, Автовокзал, 12:30' }),
    ).toBeTruthy();
  });

  it('creates a weekly departure with the chosen days and a one-date one with a date', async () => {
    const fetchMock = mockApi({
      'GET /api/transport/overview': () => json(200, overview),
      [LIST]: () => json(200, { items: [], truncated: false }),
      'POST /api/transport/departures': () => json(201, departure),
    });
    const user = await open();
    await user.click(await screen.findByRole('button', { name: 'Додати відправлення' }));
    await waitFor(() => {
      const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
      expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({
        routeId: 'r1',
        stopId: 's1',
        days: 31,
        date: null,
        time: '12:00',
        status: 'scheduled',
      });
    });
    await user.selectOptions(screen.getByLabelText('Коли їде'), 'date');
    await user.click(screen.getByRole('button', { name: 'Додати відправлення' }));
    await waitFor(() => {
      const posts = fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
      expect(posts).toHaveLength(2);
      expect(JSON.parse(String(posts[1]?.[1]?.body))).toMatchObject({ days: 0 });
      expect(JSON.parse(String(posts[1]?.[1]?.body)).date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });
  });

  it('a delayed state needs minutes and sends them with the status, saved by its own button', async () => {
    const fetchMock = mockApi({
      'GET /api/transport/overview': () => json(200, overview),
      [LIST]: () => json(200, { items: [departure], truncated: false }),
      'PATCH /api/transport/departures/d1': () =>
        json(200, { ...departure, status: 'delayed', delayMin: 25 }),
    });
    const user = await open();
    const select = await screen.findByLabelText('Стан відправлення 101, Автовокзал, 12:30');
    await user.selectOptions(select, 'delayed');
    // Choosing alone saves nothing.
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
    await user.type(screen.getByLabelText('Затримка, хв: 101, 12:30'), '25');
    await user.click(
      screen.getByRole('button', { name: 'Зберегти стан відправлення 101, Автовокзал, 12:30' }),
    );
    await waitFor(() => {
      const patch = fetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH');
      expect(JSON.parse(String(patch?.[1]?.body))).toEqual({ status: 'delayed', delayMin: 25 });
    });
    expect(
      await screen.findByText('Стан відправлення «101», Автовокзал, 12:30 змінено на «Затримка»'),
    ).toBeTruthy();
  });

  it('a refused state change is said beside its select, not elsewhere', async () => {
    mockApi({
      'GET /api/transport/overview': () => json(200, overview),
      [LIST]: () => json(200, { items: [departure], truncated: false }),
      'PATCH /api/transport/departures/d1': () =>
        json(409, errBody('stale', 'Відправлення змінено іншим користувачем')),
    });
    const user = await open();
    const select = await screen.findByLabelText('Стан відправлення 101, Автовокзал, 12:30');
    await user.selectOptions(select, 'cancelled');
    await user.click(
      screen.getByRole('button', { name: 'Зберегти стан відправлення 101, Автовокзал, 12:30' }),
    );
    const note = await screen.findByText('Відправлення змінено іншим користувачем');
    expect(note.getAttribute('role')).toBe('alert');
    expect(select.getAttribute('aria-invalid')).toBe('true');
    expect(select.getAttribute('aria-describedby')).toBe(note.id);
  });

  it('deleting a departure asks first', async () => {
    const fetchMock = mockApi({
      'GET /api/transport/overview': () => json(200, overview),
      [LIST]: () => json(200, { items: [departure], truncated: false }),
      'DELETE /api/transport/departures/d1': () => new Response(null, { status: 204 }),
    });
    const user = await open();
    await user.click(
      await screen.findByRole('button', { name: 'Видалити відправлення 101, Автовокзал, 12:30' }),
    );
    const dialog = await screen.findByRole('alertdialog');
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Видалити' }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(true),
    );
  });

  it('a weekly row says its state is for every day and links to the changes of a date (R1)', async () => {
    mockApi({
      'GET /api/transport/overview': () => json(200, overview),
      [LIST]: () => json(200, { items: [departure], truncated: false }),
    });
    const user = await open();
    const select = await screen.findByLabelText('Стан відправлення 101, Автовокзал, 12:30');
    expect(screen.queryByText(/діє щодня/)).toBeNull();
    await user.selectOptions(select, 'boarding');
    expect(screen.getByText(/діє щодня/)).toBeTruthy();
    const hint = screen.getByText(/діє щодня/);
    await user.click(within(hint).getByRole('button', { name: 'Зміни' }));
    const tab = screen
      .getAllByRole('button', { name: 'Зміни' })
      .find((b) => b.getAttribute('aria-current'));
    expect(tab).toBeTruthy();
  });

  it('clearing the past asks the server and says how much went (P1)', async () => {
    const fetchMock = mockApi({
      'GET /api/transport/overview': () => json(200, overview),
      [LIST]: () => json(200, { items: [departure], truncated: false }),
      'POST /api/transport/cleanup': () => json(200, { departures: 3, changes: 2, holidays: 1 }),
    });
    const user = await open();
    await user.click(await screen.findByRole('button', { name: 'Очистити минулі' }));
    expect(await screen.findByText(/разових рейсів 3, змін 2, свят 1/)).toBeTruthy();
    expect(fetchMock.mock.calls.some(([u]) => u === '/api/transport/cleanup')).toBe(true);
  });

  it('deleting a route names its departures and sends the number the user saw (S5)', async () => {
    const fetchMock = mockApi({
      'GET /api/transport/overview': () =>
        json(200, { ...overview, routes: [{ ...overview.routes[0], departures: 7 }] }),
      'DELETE /api/transport/routes/r1': () => new Response(null, { status: 204 }),
    });
    render(<TransportPanel role="admin" />);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: /Видалити маршрут 101|Видалити: 101/ }),
    );
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/відправлення \(7\)/)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Видалити' }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.map(([u]) => u)).toContain(
        '/api/transport/routes/r1?expectedDepartures=7',
      ),
    );
  });

  it('a cut list is flagged and the export is off with a reason', async () => {
    mockApi({
      'GET /api/transport/overview': () => json(200, overview),
      [LIST]: () => json(200, { items: [departure], truncated: true }),
    });
    await open();
    expect(await screen.findByText(/Показано не всі відправлення/)).toBeTruthy();
    const exp = screen.getByRole('button', { name: 'Експорт в Excel' });
    expect(exp.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(exp.getAttribute('aria-describedby')!)).toBeTruthy();
  });

  it('a failed list says so and offers a retry; a replace import waits', async () => {
    let fail = true;
    mockApi({
      'GET /api/transport/overview': () => json(200, overview),
      [LIST]: () =>
        fail
          ? json(500, errBody('internal', 'x'))
          : json(200, { items: [departure], truncated: false }),
    });
    const user = await open();
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Не вдалося завантажити розклад',
    );
    expect(screen.getByText(/заміна вимкнена/)).toBeTruthy();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Спробувати ще раз' }));
    expect(await screen.findByText('Показано відправлень: 1')).toBeTruthy();
  });

  it('asks for a stop and a route before the form', async () => {
    mockApi({
      'GET /api/transport/overview': () => json(200, { ...overview, stops: [], routes: [] }),
      [LIST]: () => json(200, { items: [], truncated: false }),
    });
    await open();
    expect(await screen.findByText(/Спершу додайте зупинку й маршрут/)).toBeTruthy();
  });
});

describe('transport cabinet: changes and settings', () => {
  it('saves a change on a date with the status and the delay', async () => {
    const fetchMock = mockApi({
      'GET /api/transport/overview': () => json(200, overview),
      'GET /api/transport/changes': () => json(200, { items: [], truncated: false }),
      [LIST]: () => json(200, { items: [departure], truncated: false }),
      'POST /api/transport/changes': () =>
        json(201, {
          id: 'c1',
          departureId: 'd1',
          routeName: '101',
          stopName: 'Автовокзал',
          departureTime: '12:30',
          date: '2026-12-24',
          status: 'delayed',
          delayMin: 15,
          platform: '',
          time: '',
          note: '',
        }),
    });
    render(<TransportPanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Зміни' }));
    await user.selectOptions(await screen.findByLabelText('Стан'), 'delayed');
    await user.type(screen.getByLabelText('Затримка, хв'), '15');
    await user.click(screen.getByRole('button', { name: 'Зберегти зміну' }));
    await waitFor(() => {
      const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
      expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({
        departureId: 'd1',
        status: 'delayed',
        delayMin: 15,
      });
    });
  });

  it('settings are sent whole', async () => {
    const fetchMock = mockApi({
      'GET /api/transport/overview': () => json(200, overview),
      'PUT /api/transport/settings': () => json(200, {}),
    });
    render(<TransportPanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Параметри' }));
    await user.selectOptions(await screen.findByLabelText('Групування'), 'platform');
    await user.click(screen.getByRole('button', { name: 'Зберегти' }));
    await waitFor(() => {
      const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT');
      expect(JSON.parse(String(put?.[1]?.body))).toEqual({
        pageSize: 10,
        soonMin: 10,
        horizonHours: 6,
        groupBy: 'platform',
      });
    });
  });
});

// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errBody, json, mockApi } from '../../test/helpers.js';
import { CulturePanel } from './CultureTab.js';

const overview = {
  branchId: 'b1',
  venues: [{ id: 'v1', name: 'Велика сцена', capacity: 300, sortOrder: 0, translations: {} }],
  events: [
    {
      id: 'e1',
      title: 'Лісова пісня',
      kind: 'Вистава',
      ageLimit: '12+',
      durationMin: 90,
      description: '',
      sortOrder: 0,
      translations: {},
    },
  ],
  settings: { horizonDays: 3 },
  customFields: [],
  limits: { shows: 20000, venues: 100, events: 2000, importRows: 10000 },
};
const show = {
  id: 'x1',
  eventId: 'e1',
  eventTitle: 'Лісова пісня',
  kind: 'Вистава',
  ageLimit: '12+',
  durationMin: 90,
  venueId: 'v1',
  venueName: 'Велика сцена',
  date: '2026-12-24',
  startTime: '19:00',
  endTime: '20:30',
  price: '250 грн',
  status: 'scheduled',
  note: '',
  extra: {},
};

// The list starts from today (Kyiv): the key of the mocked request carries that date.
const FROM = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' });

afterEach(() => vi.unstubAllGlobals());

describe('culture cabinet', () => {
  it('lists events and creates one with an age limit and a duration', async () => {
    const fetchMock = mockApi({
      'GET /api/culture/overview': () => json(200, overview),
      'POST /api/culture/events': () => json(201, { ...overview.events[0], id: 'e2' }),
    });
    render(<CulturePanel role="admin" />);
    expect(await screen.findByText('Лісова пісня')).toBeTruthy();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Назва'), 'Кіт у чоботях');
    await user.type(screen.getByLabelText('Вікове обмеження'), '0+');
    await user.type(screen.getByLabelText('Тривалість, хв'), '60');
    await user.click(screen.getByRole('button', { name: 'Додати подію' }));
    await waitFor(() => {
      const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
      expect(post?.[0]).toBe('/api/culture/events');
      expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({
        title: 'Кіт у чоботях',
        ageLimit: '0+',
        durationMin: 60,
      });
    });
  });

  it('hides every write control for a viewer, including the fields tab', async () => {
    mockApi({ 'GET /api/culture/overview': () => json(200, overview) });
    render(<CulturePanel role="viewer" />);
    expect(await screen.findByText('Лісова пісня')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Додати подію' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Поля' })).toBeNull();
    expect(screen.getByText('У вас права лише на перегляд.')).toBeTruthy();
  });

  it('shows a notice when the product is not available', async () => {
    mockApi({
      'GET /api/culture/overview': () =>
        json(403, { error: { code: 'product_not_available', message: 'x' } }),
    });
    render(<CulturePanel role="admin" />);
    expect((await screen.findByRole('alert')).textContent).toContain('недоступний');
  });

  it('a refused hall name sits at the input: invalid, described, focused', async () => {
    mockApi({
      'GET /api/culture/overview': () => json(200, overview),
      'POST /api/culture/venues': () =>
        json(409, errBody('venue_exists', 'Зал з такою назвою вже є')),
    });
    render(<CulturePanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Зали' }));
    const input = await screen.findByLabelText('Назва');
    await user.type(input, 'велика сцена');
    await user.click(screen.getByRole('button', { name: 'Додати зал' }));
    await waitFor(() => expect(input.getAttribute('aria-invalid')).toBe('true'));
    expect(document.activeElement).toBe(input);
  });
});

describe('culture cabinet: shows', () => {
  it('lists only upcoming shows by default and names the row in its actions', async () => {
    const fetchMock = mockApi({
      'GET /api/culture/overview': () => json(200, overview),
      [`GET /api/culture/shows?from=${FROM}`]: () => json(200, { items: [show], truncated: false }),
    });
    render(<CulturePanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Сеанси' }));
    expect(await screen.findByText('Показано сеансів: 1')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Видалити сеанс Лісова пісня, 24.12.2026, 19:00' }),
    ).toBeTruthy();
    const call = fetchMock.mock.calls.find(([u]) => String(u).startsWith('/api/culture/shows'));
    expect(String(call?.[0])).toMatch(/from=\d{4}-\d{2}-\d{2}/);
  });

  it('a new state is saved with its own button, sends only the state and is announced in its row', async () => {
    const fetchMock = mockApi({
      'GET /api/culture/overview': () => json(200, overview),
      [`GET /api/culture/shows?from=${FROM}`]: () => json(200, { items: [show], truncated: false }),
      'PATCH /api/culture/shows/x1': () => json(200, { ...show, status: 'cancelled' }),
    });
    render(<CulturePanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Сеанси' }));
    const label = 'Стан сеансу Лісова пісня, 24.12.2026, 19:00';
    await user.selectOptions(await screen.findByLabelText(label), 'cancelled');
    // Choosing alone saves nothing.
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
    await user.click(
      screen.getByRole('button', { name: 'Зберегти стан сеансу Лісова пісня, 24.12.2026, 19:00' }),
    );
    await waitFor(() => {
      const patch = fetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH');
      expect(JSON.parse(String(patch?.[1]?.body))).toEqual({ status: 'cancelled' });
    });
    expect(
      await screen.findByText(
        'Стан сеансу «Лісова пісня», 24.12.2026, 19:00 змінено на «Скасовано»',
      ),
    ).toBeTruthy();
  });

  it('a refused state change is said beside its select, not elsewhere', async () => {
    mockApi({
      'GET /api/culture/overview': () => json(200, overview),
      [`GET /api/culture/shows?from=${FROM}`]: () => json(200, { items: [show], truncated: false }),
      'PATCH /api/culture/shows/x1': () =>
        json(409, errBody('stale', 'Сеанс змінено іншим користувачем')),
    });
    render(<CulturePanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Сеанси' }));
    const select = await screen.findByLabelText('Стан сеансу Лісова пісня, 24.12.2026, 19:00');
    await user.selectOptions(select, 'moved');
    await user.click(
      screen.getByRole('button', { name: 'Зберегти стан сеансу Лісова пісня, 24.12.2026, 19:00' }),
    );
    const note = await screen.findByText('Сеанс змінено іншим користувачем');
    expect(note.getAttribute('role')).toBe('alert');
    expect(select.getAttribute('aria-invalid')).toBe('true');
    expect(select.getAttribute('aria-describedby')).toBe(note.id);
  });

  it('deleting a show asks first', async () => {
    const fetchMock = mockApi({
      'GET /api/culture/overview': () => json(200, overview),
      [`GET /api/culture/shows?from=${FROM}`]: () => json(200, { items: [show], truncated: false }),
      'DELETE /api/culture/shows/x1': () => new Response(null, { status: 204 }),
    });
    render(<CulturePanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Сеанси' }));
    await user.click(
      await screen.findByRole('button', { name: 'Видалити сеанс Лісова пісня, 24.12.2026, 19:00' }),
    );
    const dialog = await screen.findByRole('alertdialog');
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Видалити' }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(true),
    );
  });

  it('a cut list is flagged and the export is off with a reason', async () => {
    mockApi({
      'GET /api/culture/overview': () => json(200, overview),
      [`GET /api/culture/shows?from=${FROM}`]: () => json(200, { items: [show], truncated: true }),
    });
    render(<CulturePanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Сеанси' }));
    expect(await screen.findByText(/Показано не всі сеанси/)).toBeTruthy();
    const exp = screen.getByRole('button', { name: 'Експорт в Excel' });
    expect(exp.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(exp.getAttribute('aria-describedby')!)).toBeTruthy();
  });

  it('a failed list says so and offers a retry; replace import waits', async () => {
    let fail = true;
    mockApi({
      'GET /api/culture/overview': () => json(200, overview),
      [`GET /api/culture/shows?from=${FROM}`]: () =>
        fail ? json(500, errBody('internal', 'x')) : json(200, { items: [show], truncated: false }),
    });
    render(<CulturePanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Сеанси' }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Не вдалося завантажити сеанси',
    );
    expect(screen.getByText(/заміна вимкнена/)).toBeTruthy();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Спробувати ще раз' }));
    expect(await screen.findByText('Показано сеансів: 1')).toBeTruthy();
  });

  it('asks for a hall and an event before the form', async () => {
    mockApi({
      'GET /api/culture/overview': () => json(200, { ...overview, venues: [], events: [] }),
      [`GET /api/culture/shows?from=${FROM}`]: () => json(200, { items: [], truncated: false }),
    });
    render(<CulturePanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Сеанси' }));
    expect(await screen.findByText(/Спершу додайте зал і подію/)).toBeTruthy();
  });
});

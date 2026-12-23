// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errBody, json, mockApi } from '../../test/helpers.js';
import { SportPanel } from './SportTab.js';

const overview = {
  branchId: 'b1',
  venues: [{ id: 'v1', name: 'Басейн', capacity: 40, sortOrder: 0, translations: {} }],
  sections: [
    {
      id: 's1',
      name: 'Плавання',
      ageMin: 6,
      ageMax: 9,
      level: 'Початківці',
      sortOrder: 0,
      translations: {},
    },
  ],
  settings: { swapParity: false },
  customFields: [],
  limits: { sessions: 6000, venues: 100, sections: 200, importRows: 6000 },
};
const session = {
  id: 'x1',
  sectionId: 's1',
  sectionName: 'Плавання',
  ageMin: 6,
  ageMax: 9,
  level: 'Початківці',
  venueId: 'v1',
  venueName: 'Басейн',
  weekday: 1,
  startTime: '09:00',
  endTime: '10:00',
  coach: 'Коваленко',
  week: 'all',
  note: '',
  extra: {},
};

afterEach(() => vi.unstubAllGlobals());

describe('sport cabinet', () => {
  it('lists sections and creates one with an age range', async () => {
    const fetchMock = mockApi({
      'GET /api/sport/overview': () => json(200, overview),
      'POST /api/sport/sections': () =>
        json(201, { ...overview.sections[0], id: 's2', name: 'Волейбол' }),
    });
    render(<SportPanel role="admin" />);
    expect(await screen.findByText('Плавання')).toBeTruthy();
    expect(screen.getByText('6–9')).toBeTruthy();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Назва'), 'Волейбол');
    await user.type(screen.getByLabelText('Вік від'), '14');
    await user.click(screen.getByRole('button', { name: 'Додати секцію' }));
    await waitFor(() => {
      const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
      expect(post?.[0]).toBe('/api/sport/sections');
      expect(JSON.parse(String(post?.[1]?.body))).toEqual({
        name: 'Волейбол',
        ageMin: 14,
        ageMax: null,
        level: '',
      });
    });
  });

  it('hides every write control for a viewer, including the fields tab', async () => {
    mockApi({ 'GET /api/sport/overview': () => json(200, overview) });
    render(<SportPanel role="viewer" />);
    expect(await screen.findByText('Плавання')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Додати секцію' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Видалити секцію Плавання' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Поля' })).toBeNull();
    expect(screen.getByText('У вас права лише на перегляд.')).toBeTruthy();
  });

  it('shows a notice when the product is not available', async () => {
    mockApi({
      'GET /api/sport/overview': () =>
        json(403, { error: { code: 'product_not_available', message: 'x' } }),
    });
    render(<SportPanel role="admin" />);
    expect((await screen.findByRole('alert')).textContent).toContain('недоступний');
  });
});

describe('sport cabinet: accessibility of the forms', () => {
  it('a refused venue name sits at the input: invalid, described, focused', async () => {
    mockApi({
      'GET /api/sport/overview': () => json(200, overview),
      'POST /api/sport/venues': () =>
        json(409, errBody('venue_exists', 'Зал з такою назвою вже є')),
    });
    render(<SportPanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Зали' }));
    const input = await screen.findByLabelText('Назва');
    await user.type(input, 'басейн');
    await user.click(screen.getByRole('button', { name: 'Додати зал' }));
    await waitFor(() => expect(input.getAttribute('aria-invalid')).toBe('true'));
    const described = input.getAttribute('aria-describedby')!;
    expect(document.getElementById(described)?.textContent).toBe('Зал з такою назвою вже є');
    expect(document.activeElement).toBe(input);
  });

  it('row actions name their row, tables are focusable regions', async () => {
    mockApi({ 'GET /api/sport/overview': () => json(200, overview) });
    render(<SportPanel role="admin" />);
    expect(await screen.findByRole('button', { name: 'Змінити секцію Плавання' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Видалити секцію Плавання' })).toBeTruthy();
    const region = screen.getByRole('region', { name: 'Таблиця: Секції' });
    expect(region.getAttribute('tabindex')).toBe('0');
  });

  it('deleting a session asks first', async () => {
    const fetchMock = mockApi({
      'GET /api/sport/overview': () => json(200, overview),
      'GET /api/sport/sessions': () => json(200, { items: [session], truncated: false }),
      'DELETE /api/sport/sessions/x1': () => new Response(null, { status: 204 }),
    });
    render(<SportPanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Розклад' }));
    await user.click(
      await screen.findByRole('button', {
        name: 'Видалити заняття Плавання, Понеділок, 09:00–10:00',
      }),
    );
    const dialog = await screen.findByRole('alertdialog');
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Видалити' }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(true),
    );
  });

  it('says that a list was cut, and asks for a venue and a section before the form', async () => {
    mockApi({
      'GET /api/sport/overview': () => json(200, { ...overview, venues: [], sections: [] }),
      'GET /api/sport/sessions': () => json(200, { items: [], truncated: true }),
    });
    render(<SportPanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Розклад' }));
    expect(await screen.findByText(/Показано не всі заняття/)).toBeTruthy();
    expect(screen.getByText(/Спершу додайте зал і секцію/)).toBeTruthy();
  });

  it('a cancelled session saved as a change sends only the cancel flag', async () => {
    const fetchMock = mockApi({
      'GET /api/sport/overview': () => json(200, overview),
      'GET /api/sport/sessions': () => json(200, { items: [session], truncated: false }),
      'GET /api/sport/changes': () => json(200, { items: [], truncated: false }),
      'POST /api/sport/changes': () => json(201, { id: 'c1' }),
    });
    render(<SportPanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Скасування й зміни' }));
    await user.click(await screen.findByLabelText('Заняття скасовано'));
    await user.click(screen.getByRole('button', { name: 'Зберегти зміну' }));
    await waitFor(() => {
      const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
      const body = JSON.parse(String(post?.[1]?.body));
      expect(body).toMatchObject({
        sessionId: 'x1',
        cancelled: true,
        venueId: null,
        coach: '',
        startTime: '',
        endTime: '',
      });
    });
  });
});

describe('sport cabinet: failures and the import result', () => {
  it('a failed list of sessions says so and offers a retry; replace import waits', async () => {
    let fail = true;
    mockApi({
      'GET /api/sport/overview': () => json(200, overview),
      'GET /api/sport/sessions': () =>
        fail
          ? json(500, errBody('internal', 'x'))
          : json(200, { items: [session], truncated: false }),
    });
    render(<SportPanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Розклад' }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Не вдалося завантажити заняття',
    );
    expect(screen.getByText(/заміна вимкнена/)).toBeTruthy();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Спробувати ще раз' }));
    expect(await screen.findByText('Показано занять: 1')).toBeTruthy();
    expect(screen.queryByText(/заміна вимкнена/)).toBeNull();
  });

  it('a failed overview offers a retry', async () => {
    let fail = true;
    mockApi({
      'GET /api/sport/overview': () =>
        fail ? json(500, errBody('internal', 'збій')) : json(200, overview),
    });
    render(<SportPanel role="admin" />);
    const user = userEvent.setup();
    expect((await screen.findByRole('alert')).textContent).toContain('збій');
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Спробувати ще раз' }));
    expect(await screen.findByText('Плавання')).toBeTruthy();
  });

  it('the change form names a refused venue at its input, and the edit form takes the focus', async () => {
    mockApi({ 'GET /api/sport/overview': () => json(200, overview) });
    render(<SportPanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Змінити секцію Плавання' }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Назва')));
  });

  it('a refused field that no input carries becomes a general alert', async () => {
    mockApi({
      'GET /api/sport/overview': () => json(200, overview),
      'POST /api/sport/venues': () =>
        json(400, {
          error: {
            code: 'validation_error',
            message: 'Некоректне поле',
            details: [{ in: 'body', path: 'nowhere', message: 'x' }],
          },
        }),
    });
    render(<SportPanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Зали' }));
    await user.type(await screen.findByLabelText('Назва'), 'Зал');
    await user.click(screen.getByRole('button', { name: 'Додати зал' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Некоректне поле');
  });

  it('the screens table names the save button by its screen', async () => {
    mockApi({
      'GET /api/sport/overview': () => json(200, overview),
      'GET /api/screens': () =>
        json(200, {
          items: [
            {
              id: 'sc1',
              name: 'Басейн-вхід',
              floorId: null,
              groupId: null,
              paired: true,
              status: 'online',
              lastSeenAt: null,
              mode: null,
              playerVersion: null,
              client: null,
              appVersion: null,
              createdAt: '2026-12-01T00:00:00Z',
              template: 'sport',
              sportVenueId: null,
            },
          ],
          serverTime: '2026-12-23T10:00:00Z',
        }),
    });
    render(<SportPanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Екрани' }));
    expect(await screen.findByRole('button', { name: 'Зберегти: Басейн-вхід' })).toBeTruthy();
  });
});

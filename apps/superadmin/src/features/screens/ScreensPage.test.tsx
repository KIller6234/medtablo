// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json, mockApi } from '../../test/helpers.js';
import { ScreensPage } from './ScreensPage.js';

const list = {
  total: 2,
  page: 1,
  pageSize: 50,
  items: [
    {
      id: 's1',
      name: 'Хол',
      client: { id: 'c1', name: 'Поліклініка' },
      branch: 'Амбулаторія',
      floor: { number: 2, name: 'Педіатрія' },
      status: 'online',
      lastSeenAt: '2026-12-08T10:00:00.000Z',
    },
    {
      id: 's2',
      name: 'Коридор',
      client: { id: 'c1', name: 'Поліклініка' },
      branch: null,
      floor: null,
      status: 'never',
      lastSeenAt: null,
    },
  ],
};
const base = {
  'GET /api/platform/screens/clients': () =>
    json(200, { items: [{ id: 'c1', name: 'Поліклініка' }] }),
  'GET /api/platform/screens?': () => json(200, list),
};

beforeEach(() => {
  window.location.hash = '#/screens';
});
afterEach(() => vi.unstubAllGlobals());

describe('screens', () => {
  it('shows every column; what is not stored is a dash', async () => {
    mockApi(base);
    render(<ScreensPage />);
    const table = await screen.findByRole('table');
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toEqual([
      'Екран',
      'Клієнт',
      'Філія',
      'Поверх / зона',
      'Статус',
      'Версія APK',
      'Тип пристрою',
      'Останній зв’язок',
    ]);
    const [, first, second] = within(table).getAllByRole('row');
    expect(first!.textContent).toContain('2: Педіатрія');
    expect(first!.textContent).toContain('На зв’язку');
    expect(within(first!).getByRole('link', { name: 'Поліклініка' }).getAttribute('href')).toBe(
      '#/clients/c1',
    );
    expect(second!.textContent).toContain('Усі поверхи');
    expect(second!.textContent).toContain('Не підключався');
    expect(within(second!).getAllByText('—')).toHaveLength(4);
  });

  it('names an unpaired screen "Відв’язаний"', async () => {
    mockApi({
      ...base,
      'GET /api/platform/screens?': () =>
        json(200, {
          ...list,
          items: [{ ...list.items[0]!, name: 'Старий', status: 'unpaired' }],
        }),
    });
    render(<ScreensPage />);
    const table = await screen.findByRole('table');
    expect(within(table).getByText('Відв’язаний')).toBeTruthy();
  });

  it('puts the filters into the address and asks the server with them', async () => {
    const fetchMock = mockApi({
      ...base,
      'GET /api/platform/screens?search=%D1%85%D0%BE%D0%BB&client=c1&status=offline': () =>
        json(200, { ...list, total: 0, items: [] }),
    });
    render(<ScreensPage />);
    await screen.findByRole('table');
    await userEvent.type(screen.getByLabelText(/Пошук/), 'хол');
    await userEvent.selectOptions(screen.getByLabelText('Клієнт'), 'c1');
    await userEvent.selectOptions(screen.getByLabelText('Зв’язок'), 'offline');
    await userEvent.click(screen.getByRole('button', { name: 'Знайти' }));
    expect(await screen.findByText('Екранів за цими умовами немає.')).toBeTruthy();
    expect(window.location.hash).toContain('status=offline');
    expect(fetchMock.mock.calls.at(-1)![0]).toContain('client=c1');
  });

  it('goes to the next page', async () => {
    mockApi({
      ...base,
      'GET /api/platform/screens?': () => json(200, { ...list, total: 120 }),
      'GET /api/platform/screens?page=2': () => json(200, { ...list, total: 120, page: 2 }),
    });
    render(<ScreensPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Наступна' }));
    expect(await screen.findByText(/2 \/ 3/)).toBeTruthy();
  });
});

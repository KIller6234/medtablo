// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errBody, json, mockApi } from '../../test/helpers.js';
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

  it('shows the device type from the last heartbeat', async () => {
    mockApi({
      ...base,
      'GET /api/platform/screens?': () =>
        json(200, {
          ...list,
          items: [
            { ...list.items[0]!, device: 'android', appVersion: '0.2.0' },
            { ...list.items[1]!, device: 'browser' },
          ],
        }),
    });
    render(<ScreensPage />);
    const [, first, second] = within(await screen.findByRole('table')).getAllByRole('row');
    expect(first!.textContent).toContain('Android');
    expect(second!.textContent).toContain('Браузер');
    expect(screen.getByRole('table').textContent).toContain('0.2.0');
  });
});

describe('unpair', () => {
  const owned = { ...list, canUnpair: true };
  const withUnpaired = {
    ...owned,
    items: [...list.items, { ...list.items[0]!, id: 's3', name: 'Старий', status: 'unpaired' }],
  };
  const sent = (fn: ReturnType<typeof mockApi>) =>
    fn.mock.calls.filter(([, init]) => init?.method === 'POST');

  it('the manager has no actions column and no button', async () => {
    mockApi(base);
    render(<ScreensPage />);
    const table = await screen.findByRole('table');
    expect(within(table).queryByRole('columnheader', { name: 'Дії' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Відв’язати/ })).toBeNull();
  });

  it('the owner has a button on a paired screen only, named with the screen', async () => {
    mockApi({ ...base, 'GET /api/platform/screens?': () => json(200, withUnpaired) });
    render(<ScreensPage />);
    await screen.findByRole('table');
    expect(screen.getByRole('columnheader', { name: 'Дії' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Відв’язати екран «Хол»' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Відв’язати екран «Коридор»' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Відв’язати екран «Старий»' })).toBeNull();
  });

  it('asks to confirm with the screen and the client, wants a reason, then sends it and reloads', async () => {
    let unpaired = false;
    const fn = mockApi({
      ...base,
      'GET /api/platform/screens?': () =>
        json(
          200,
          unpaired ? { ...owned, items: [{ ...list.items[0]!, status: 'unpaired' }] } : owned,
        ),
      'POST /api/platform/screens/s1/unpair': () => {
        unpaired = true;
        return json(200, { id: 's1', status: 'unpaired', changed: true });
      },
    });
    render(<ScreensPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Відв’язати екран «Хол»' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('«Хол»');
    expect(dialog.textContent).toContain('«Поліклініка»');
    expect(dialog.textContent).toContain('код підключення');

    await userEvent.click(within(dialog).getByRole('button', { name: 'Відв’язати' }));
    expect(within(dialog).getByRole('alert')).toBeTruthy();
    expect(sent(fn)).toHaveLength(0);

    await userEvent.type(within(dialog).getByRole('textbox'), 'Переносимо в інший кабінет');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Відв’язати' }));
    expect(await screen.findByText('Екран «Хол» відв’язано.')).toBeTruthy();
    const [url, init] = sent(fn)[0]!;
    expect(url).toBe('/api/platform/screens/s1/unpair');
    expect(JSON.parse(init!.body as string)).toEqual({ reason: 'Переносимо в інший кабінет' });
    expect(screen.queryByRole('button', { name: 'Відв’язати екран «Хол»' })).toBeNull();
    // The button is gone: the focus is on the result line, not lost on the body.
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByText(/відв’язано/)));
  });

  it('the dialog is described by the consequences; names with "$&" are shown as typed', async () => {
    mockApi({
      ...base,
      'GET /api/platform/screens?': () =>
        json(200, { ...owned, items: [{ ...list.items[0]!, name: 'А$&Б' }] }),
    });
    render(<ScreensPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Відв’язати екран «А$&Б»' }));
    const dialog = screen.getByRole('dialog');
    const described = document.getElementById(dialog.getAttribute('aria-describedby') ?? '');
    expect(described?.textContent).toContain('«А$&Б»');
  });

  it('cancel sends nothing; a repeat ("already unpaired") is told as such', async () => {
    const fn = mockApi({
      ...base,
      'GET /api/platform/screens?': () => json(200, owned),
      'POST /api/platform/screens/s2/unpair': () =>
        json(200, { id: 's2', status: 'unpaired', changed: false }),
    });
    render(<ScreensPage />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Відв’язати екран «Коридор»' }),
    );
    await userEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Скасувати' }),
    );
    expect(sent(fn)).toHaveLength(0);

    await userEvent.click(screen.getByRole('button', { name: 'Відв’язати екран «Коридор»' }));
    await userEvent.type(within(screen.getByRole('dialog')).getByRole('textbox'), 'ще раз');
    await userEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Відв’язати' }),
    );
    expect(await screen.findByText('Екран «Коридор» вже був відв’язаний.')).toBeTruthy();
  });

  it('a refusal stays in the dialog with its text; the list is not changed', async () => {
    mockApi({
      ...base,
      'GET /api/platform/screens?': () => json(200, owned),
      'POST /api/platform/screens/s1/unpair': () =>
        json(404, errBody('not_found', 'Екран не знайдено')),
    });
    render(<ScreensPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Відв’язати екран «Хол»' }));
    const dialog = screen.getByRole('dialog');
    await userEvent.type(within(dialog).getByRole('textbox'), 'причина');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Відв’язати' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('Екран не знайдено');
    expect(screen.getByRole('button', { name: 'Відв’язати екран «Хол»' })).toBeTruthy();
  });
});

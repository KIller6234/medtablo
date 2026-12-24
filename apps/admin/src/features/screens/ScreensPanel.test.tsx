// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setActiveBranch } from '../../api/client.js';
import { errBody, json } from '../../test/helpers.js';
import { ScreensPanel } from './ScreensPanel.js';
import { NOW, floorOf, installApi, screenOf, type Api } from './testApi.js';

let api: Api;

// jsdom ignores `inert`; browsers do not: focus() on an element inside [inert] does nothing.
const realFocus = HTMLElement.prototype.focus;
beforeEach(() => {
  api = installApi({
    floors: [floorOf('f1', 1, 'Перший'), floorOf('f2', 2)],
    screens: [
      screenOf('a', { name: 'Реєстратура', floorId: 'f1' }),
      screenOf('b', {
        name: 'Коридор',
        status: 'offline',
        lastSeenAt: '2026-01-05T08:07:00.000Z',
        mode: null,
      }),
      screenOf('c', {
        name: 'Новий',
        status: 'never',
        lastSeenAt: null,
        mode: null,
        playerVersion: null,
        client: null,
      }),
    ],
  });
  HTMLElement.prototype.focus = function focus(this: HTMLElement, o?: FocusOptions) {
    if (this.closest('[inert]')) return;
    realFocus.call(this, o);
  };
});
afterEach(() => {
  setActiveBranch(null);
  HTMLElement.prototype.focus = realFocus;
  vi.unstubAllGlobals();
});

const renderPanel = (canEdit = true) => render(<ScreensPanel canEdit={canEdit} />);
const rowOf = (name: RegExp | string) => screen.getByRole('row', { name });

describe('ScreensPanel: floors of the whole clinic', () => {
  it('asks for the floors without the active branch (a screen may sit on any floor)', async () => {
    setActiveBranch('branch-x');
    renderPanel();
    await screen.findByRole('table');
    const floorCalls = vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => String(url).startsWith('/api/floors'));
    expect(floorCalls.length).toBeGreaterThan(0);
    for (const [, init] of floorCalls) {
      expect(new Headers(init?.headers).get('x-branch-id')).toBeNull();
    }
  });
});

describe('ScreensPanel: view', () => {
  it('shows the status as text with an icon, floor, mode and version; no h1', async () => {
    renderPanel();
    await screen.findByRole('table');
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Назва',
      'Поверх',
      'Табло',
      'Статус',
      'Режим',
      'Версія',
      'Дії',
    ]);
    const online = rowOf(/Реєстратура/);
    expect(within(online).getByText('Онлайн')).toBeTruthy();
    expect(within(online).getByText('Поверх 1, Перший')).toBeTruthy();
    expect(within(online).getByText('Розклад')).toBeTruthy();
    expect(within(online).getByText('1.0.0 · Браузер')).toBeTruthy();
    expect(online.querySelector('[data-status="online"] svg')).toBeTruthy();

    const offline = rowOf(/Коридор/);
    expect(within(offline).getByText(/^Немає зв’язку з \d\d:\d\d$/)).toBeTruthy();
    expect(offline.querySelector('[data-status="offline"] svg')).toBeTruthy();
    expect(within(offline).getByText('Усі поверхи')).toBeTruthy();

    const never = rowOf(/Новий/);
    expect(within(never).getByText('Ще не підключався')).toBeTruthy();
    expect(screen.getByText('Онлайн: 1 з 3. Немає зв’язку: Коридор')).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    // The three states have three different icons, not one icon in three colours.
    const shapes = [online, offline, never].map((r) => r.querySelector('svg')!.innerHTML);
    expect(new Set(shapes).size).toBe(3);
  });

  it('shows the date of the last contact when it was not today', async () => {
    api.screens = [
      screenOf('z', { status: 'offline', lastSeenAt: '2026-01-03T09:15:00.000Z', mode: null }),
    ];
    renderPanel();
    // Format only: the clock time depends on the time zone of the machine, the date does not differ.
    expect(await screen.findByText(/^Немає зв’язку з \d\d\.\d\d \d\d:\d\d$/)).toBeTruthy();
  });

  it('viewer sees the list without any control', async () => {
    renderPanel(false);
    await screen.findByRole('table');
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Дії' })).toBeNull();
  });

  it('empty state explains how to connect; the action only for editors', async () => {
    api.screens = [];
    const { unmount } = renderPanel(true);
    expect(await screen.findByText('Екранів ще немає')).toBeTruthy();
    expect(screen.getByText(/покаже 6-значний код/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Підключити екран' })).toBeTruthy();
    unmount();
    renderPanel(false);
    expect(await screen.findByText('У закладі поки немає підключених екранів.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Підключити екран' })).toBeNull();
  });

  it('shows a load error with a retry that works', async () => {
    api.fail['GET /api/screens'] = () => json(500, errBody('internal_error', 'x'));
    renderPanel();
    expect(await screen.findByText(/Не вдалося завантажити екрани/)).toBeTruthy();
    delete api.fail['GET /api/screens'];
    await userEvent.click(screen.getByRole('button', { name: 'Спробувати ще раз' }));
    expect(await screen.findByRole('table')).toBeTruthy();
  });
});

describe('ScreensPanel: edit', () => {
  it('sends only the changed fields and refreshes the row', async () => {
    renderPanel();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Перенести: Реєстратура' }));
    const panel = screen.getByRole('group', { name: 'Редагування екрана Реєстратура' });
    const name = within(panel).getByRole('textbox');
    expect(document.activeElement).toBe(name);
    await userEvent.clear(name);
    await userEvent.type(name, 'Каса{Enter}');
    await screen.findByText('Каса');
    expect(api.mutations()).toEqual([
      { method: 'PATCH', url: '/api/screens/a', body: { name: 'Каса' } },
    ]);
  });

  it('floor change to "all floors" sends floorId null; no change sends nothing', async () => {
    renderPanel();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Перенести: Реєстратура' }));
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: /Поверх екрана/ }),
      'Усі поверхи',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }));
    await waitFor(() => expect(api.mutations()).toHaveLength(1));
    expect(api.mutations()[0]!.body).toEqual({ floorId: null });
    await userEvent.click(screen.getByRole('button', { name: 'Перенести: Коридор' }));
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }));
    await screen.findByRole('table');
    expect(api.mutations()).toHaveLength(1);
  });

  it('an empty name is refused next to the field without a request; Esc cancels', async () => {
    renderPanel();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Перенести: Реєстратура' }));
    const name = screen.getByRole('textbox');
    await userEvent.clear(name);
    await userEvent.keyboard('{Enter}');
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(name);
    expect(api.mutations()).toHaveLength(0);
    await userEvent.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: /Редагування екрана/ })).toBeNull(),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Перенести: Реєстратура' }),
      ),
    );
  });

  it('a floor deleted meanwhile is reported at the floor field', async () => {
    renderPanel();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Перенести: Реєстратура' }));
    api.fail['PATCH /api/screens/a'] = () => json(400, errBody('floor_not_found', 'x'));
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: /Поверх екрана/ }),
      'Поверх 2',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }));
    const select = await screen.findByRole('combobox', { name: /Поверх екрана/ });
    await waitFor(() => expect(select.getAttribute('aria-invalid')).toBe('true'));
    expect(document.activeElement).toBe(select);
  });
});

describe('ScreensPanel: delete', () => {
  const ask = async (name = 'Реєстратура') => {
    renderPanel();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: `Видалити: ${name}` }));
    return screen.getByRole('alertdialog');
  };

  it('explains the consequence, cancels without a request and returns the focus', async () => {
    const dlg = await ask();
    expect(within(dlg).getByText(/перестане отримувати розклад і покаже новий код/)).toBeTruthy();
    expect(document.activeElement).toBe(within(dlg).getByRole('button', { name: 'Скасувати' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(api.mutations()).toHaveLength(0);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Видалити: Реєстратура' }),
      ),
    );
  });

  it('deletes, announces, reloads and puts the focus on the table', async () => {
    const dlg = await ask();
    await userEvent.click(within(dlg).getByRole('button', { name: 'Видалити' }));
    await waitFor(() => expect(screen.queryByText('Реєстратура')).toBeNull());
    expect(api.mutations()).toEqual([{ method: 'DELETE', url: '/api/screens/a', body: undefined }]);
    expect(await screen.findByText('Екран «Реєстратура» видалено')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('region')));
  });

  it('an already removed screen ends in the same state; other errors stay in the dialog', async () => {
    const dlg = await ask();
    api.fail['DELETE /api/screens/a'] = () => json(404, errBody('not_found', 'x'));
    await userEvent.click(within(dlg).getByRole('button', { name: 'Видалити' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('shows a server error inside the dialog and keeps it open', async () => {
    const dlg = await ask();
    api.fail['DELETE /api/screens/a'] = () => json(500, errBody('internal_error', 'x'));
    await userEvent.click(within(dlg).getByRole('button', { name: 'Видалити' }));
    expect(await within(dlg).findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alertdialog')).toBeTruthy();
  });
});

describe('ScreensPanel: live note', () => {
  it('has a polite live region that stays empty on the first load', async () => {
    renderPanel();
    await screen.findByRole('table');
    const note = document.querySelector('[data-offline-note]')!;
    expect(note.getAttribute('aria-live')).toBe('polite');
    expect(note.textContent).toBe('');
  });
});

/** What the 20 s poll does, without waiting for 20 s: becoming visible again reloads at once. */
const poll = () => act(() => void document.dispatchEvent(new Event('visibilitychange')));

describe('ScreensPanel: list details', () => {
  it('shows offline screens first, then never connected, then online', async () => {
    renderPanel();
    await screen.findByRole('table');
    const names = screen.getAllByRole('rowheader').map((h) => h.textContent);
    expect(names).toEqual(['Коридор', 'Новий', 'Реєстратура']);
  });

  it('puts the full time in the title, hides "last activity" for a screen seen a moment ago', async () => {
    api.screens = [
      screenOf('a', { name: 'Щойно', lastSeenAt: NOW }),
      screenOf('b', { name: 'Давніше', lastSeenAt: '2026-01-05T11:58:00.000Z' }),
    ];
    renderPanel();
    await screen.findByRole('table');
    const fresh = rowOf(/Щойно/);
    expect(within(fresh).queryByText(/Остання активність/)).toBeNull();
    expect(fresh.querySelector('[data-status]')!.getAttribute('title')).toBe(NOW);
    expect(within(rowOf(/Давніше/)).getByText(/^Остання активність: \d\d:\d\d$/)).toBeTruthy();
  });

  it('says what "all floors" means', async () => {
    renderPanel();
    await screen.findByRole('table');
    expect(
      within(rowOf(/Коридор/)).getByText('показує всіх лікарів з колонкою «Пов.»'),
    ).toBeTruthy();
    expect(within(rowOf(/Реєстратура/)).queryByText(/колонкою/)).toBeNull();
  });

  it.each([
    [1, '1 екран'],
    [2, '2 екрани'],
    [5, '5 екранів'],
    [11, '11 екранів'],
    [21, '21 екран'],
  ])('the table is named with the plural count: %i -> %s', async (n, label) => {
    api.screens = Array.from({ length: n }, (_, i) => screenOf(`s${i}`, { name: `Е${i}` }));
    renderPanel();
    expect(await screen.findByRole('table', { name: `Екрани закладу: ${label}` })).toBeTruthy();
  });

  it('the summary above the table names the offline screens and counts only online ones', async () => {
    api.screens = [
      screenOf('a', { name: 'Один' }),
      screenOf('b', { name: 'Два', status: 'offline' }),
      screenOf('c', { name: 'Три', status: 'offline' }),
    ];
    renderPanel();
    expect(await screen.findByText('Онлайн: 1 з 3. Немає зв’язку: Два, Три')).toBeTruthy();
  });
});

describe('ScreensPanel: a screen removed by someone else', () => {
  it('closes the editor of a screen that vanished from the list and says so', async () => {
    renderPanel();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Перенести: Реєстратура' }));
    expect(screen.getByRole('group', { name: /Редагування екрана/ })).toBeTruthy();
    api.screens = api.screens.filter((s) => s.id !== 'a');
    await poll();
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: /Редагування екрана/ })).toBeNull(),
    );
    expect(await screen.findByText('Екран був видалений іншим користувачем')).toBeTruthy();
    const connect = screen.getByRole('button', { name: 'Підключити екран' });
    expect(connect.hasAttribute('disabled')).toBe(false);
    expect(
      screen.getByRole('button', { name: 'Перенести: Коридор' }).hasAttribute('disabled'),
    ).toBe(false);
  });

  it('a stale status message is cleared when the connect dialog opens', async () => {
    renderPanel();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Видалити: Реєстратура' }));
    api.screens = api.screens.filter((s) => s.id !== 'a');
    await poll();
    expect(await screen.findByText('Екран був видалений іншим користувачем')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Підключити екран' }));
    await screen.findByRole('dialog', { name: 'Підключення екрана' });
    await waitFor(() =>
      expect(screen.queryByText('Екран був видалений іншим користувачем')).toBeNull(),
    );
  });

  it('closes the disconnect dialog of a screen that vanished and says so', async () => {
    renderPanel();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Видалити: Реєстратура' }));
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    api.screens = api.screens.filter((s) => s.id !== 'a');
    await poll();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(await screen.findByText('Екран був видалений іншим користувачем')).toBeTruthy();
    expect(api.mutations()).toHaveLength(0);
  });

  it('the live note does not talk over the removal of an offline screen', async () => {
    renderPanel();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Видалити: Коридор' }));
    await userEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Видалити' }),
    );
    expect(await screen.findByText('Екран «Коридор» видалено')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Коридор')).toBeNull());
    expect(document.querySelector('[data-offline-note]')!.textContent).toBe('');
  });

  it('still announces a screen that comes back online', async () => {
    renderPanel();
    await screen.findByRole('table');
    api.screens = api.screens.map((s) => (s.id === 'b' ? { ...s, status: 'online' } : s));
    await poll();
    await waitFor(() =>
      expect(document.querySelector('[data-offline-note]')!.textContent).toBe('Онлайн: 2 з 3'),
    );
  });
});

describe('ScreensPanel: delete text', () => {
  it('says the screen disappears and the TV stops at once; an alert adds a line', async () => {
    api.screens = [
      screenOf('a', { name: 'Тривожний', mode: 'alert' }),
      screenOf('b', { name: 'Спокійний' }),
    ];
    renderPanel();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Видалити: Спокійний' }));
    let dlg = screen.getByRole('alertdialog');
    expect(within(dlg).getByText(/Екран зникне зі списку, а табло одразу перестане/)).toBeTruthy();
    expect(within(dlg).queryByText(/показано тривогу/)).toBeNull();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await userEvent.click(screen.getByRole('button', { name: 'Видалити: Тривожний' }));
    dlg = screen.getByRole('alertdialog');
    expect(within(dlg).getByText('Зараз на екрані показано тривогу, і вона зникне.')).toBeTruthy();
  });
});

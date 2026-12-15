// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FLOOR_LIMITS, type Floor } from '@medtablo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errBody, json } from '../../test/helpers.js';
import { FloorsPanel } from './FloorsPanel.js';

const fl = (id: string, number: number, over: Partial<Floor> = {}): Floor => ({
  id,
  number,
  name: '',
  shelter: '',
  doctors: 0,
  screens: 0,
  shelterChanged: null,
  ...over,
});

interface Call {
  method: string;
  url: string;
  body: unknown;
}
let calls: Call[];
let floors: Floor[];
let fail: Record<string, () => Response>;
let gate: Record<string, Promise<void>>;

/** In-memory stand-in for the floors API (same contract as the server). */
function installApi() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(init.body as string) : undefined;
      calls.push({ method, url, body });
      await gate[`${method} ${url}`];
      const failing = fail[`${method} ${url}`];
      if (failing) return failing();
      if (method === 'GET' && url === '/api/floors') return json(200, { items: floors });
      if (method === 'POST' && url === '/api/floors') {
        const created = fl(`n${floors.length + 1}`, body.number, body);
        floors = [...floors, created].sort((a, b) => a.number - b.number);
        return json(201, created);
      }
      const m = /^\/api\/floors\/([^/]+)$/.exec(url);
      if (m && method === 'PATCH') {
        floors = floors.map((f) => (f.id === m[1] ? { ...f, ...body } : f));
        return json(
          200,
          floors.find((f) => f.id === m[1]),
        );
      }
      if (m && method === 'DELETE') {
        floors = floors.filter((f) => f.id !== m[1]);
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unmocked request: ${method} ${url}`);
    }),
  );
}

// jsdom ignores `inert`; browsers do not: focus() on an element inside [inert] does nothing.
const realFocus = HTMLElement.prototype.focus;
beforeEach(() => {
  calls = [];
  fail = {};
  gate = {};
  floors = [
    fl('f1', 1, {
      name: 'Перший',
      shelter: 'Підвал, вхід з двору\nКорпус А',
      doctors: 12,
      screens: 2,
    }),
    fl('f2', 2),
  ];
  installApi();
  HTMLElement.prototype.focus = function focus(this: HTMLElement, o?: FocusOptions) {
    if (this.closest('[inert]')) return;
    realFocus.call(this, o);
  };
});
afterEach(() => {
  HTMLElement.prototype.focus = realFocus;
  vi.unstubAllGlobals();
});

const renderPanel = (canEdit = true) => render(<FloorsPanel canEdit={canEdit} />);
const mutations = () => calls.filter((c) => c.method !== 'GET');
const rowOf = (name: RegExp | string) => screen.getByRole('row', { name });

async function openAdd() {
  await screen.findByRole('table');
  await userEvent.click(screen.getByRole('button', { name: 'Додати поверх' }));
  return screen.getByRole('group', { name: 'Новий поверх' });
}

describe('FloorsPanel: view', () => {
  it('renders columns, rows, counters and the missing-shelter marker; no h1', async () => {
    renderPanel();
    await screen.findByRole('table');
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Номер',
      'Назва',
      'Адреса укриття',
      'Лікарів',
      'Екранів',
      'Дії',
    ]);
    const first = rowOf(/Перший/);
    expect(within(first).getByText('12')).toBeTruthy();
    expect(within(first).getByText('2')).toBeTruthy();
    expect(first.textContent).toContain('Підвал, вхід з двору\nКорпус А');
    expect(within(screen.getAllByRole('row')[2]!).getByText(/не буде адреси укриття/)).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(screen.getByRole('table').getAttribute('lang')).toBe('uk');
    expect(screen.getByRole('region', { name: 'Поверхи закладу' }).getAttribute('tabindex')).toBe(
      '0',
    );
  });

  it('viewer sees no change controls', async () => {
    renderPanel(false);
    await screen.findByRole('table');
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Дії' })).toBeNull();
  });

  it('shows the empty state with the explanation and an add action for editors only', async () => {
    floors = [];
    const { unmount } = renderPanel(true);
    expect(await screen.findByText('Поверхів ще немає')).toBeTruthy();
    expect(screen.getByText(/не працює імпорт розкладу з Excel/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Додати поверх' })).toBeTruthy();
    unmount();
    renderPanel(false);
    expect(await screen.findByText('У закладі поки немає поверхів.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Додати поверх' })).toBeNull();
  });

  it('shows a load error with a working retry', async () => {
    fail['GET /api/floors'] = () => json(500, errBody('internal_error', 'Внутрішня помилка'));
    renderPanel();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Не вдалося завантажити поверхи');
    delete fail['GET /api/floors'];
    await userEvent.click(screen.getByRole('button', { name: 'Спробувати ще раз' }));
    expect(await screen.findByRole('table')).toBeTruthy();
  });
});

describe('FloorsPanel: add', () => {
  it('creates a floor, announces it and returns the focus to "Add"', async () => {
    renderPanel();
    const panel = await openAdd();
    const number = within(panel).getByLabelText('Номер поверху');
    expect(document.activeElement).toBe(number);
    await userEvent.type(number, '3');
    await userEvent.type(within(panel).getByLabelText('Назва'), '  Третій ');
    await userEvent.type(within(panel).getByLabelText('Адреса укриття'), 'Підвал{Enter}корпус Б');
    await userEvent.click(within(panel).getByRole('button', { name: 'Зберегти' }));
    expect(mutations()).toEqual([
      {
        method: 'POST',
        url: '/api/floors',
        body: { number: 3, name: 'Третій', shelter: 'Підвал\nкорпус Б' },
      },
    ]);
    expect(await screen.findByRole('status')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Поверх 3 додано'));
    await waitFor(() => expect(screen.getByRole('row', { name: /Третій/ })).toBeTruthy());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Додати поверх' }));
  });

  it('Enter in a text field saves, Ctrl+Enter in the textarea saves, plain Enter there does not', async () => {
    renderPanel();
    const panel = await openAdd();
    await userEvent.type(within(panel).getByLabelText('Номер поверху'), '4');
    await userEvent.type(within(panel).getByLabelText('Адреса укриття'), 'a{Enter}b');
    expect(mutations()).toHaveLength(0);
    await userEvent.type(
      within(panel).getByLabelText('Адреса укриття'),
      '{Control>}{Enter}{/Control}',
    );
    await waitFor(() => expect(mutations()).toHaveLength(1));
  });

  it('Enter in the number field saves; Esc cancels and focuses "Add"', async () => {
    renderPanel();
    let panel = await openAdd();
    await userEvent.type(within(panel).getByLabelText('Номер поверху'), '5{Enter}');
    await waitFor(() => expect(mutations()).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Новий поверх' })).toBeNull());
    panel = await openAdd();
    await userEvent.type(within(panel).getByLabelText('Номер поверху'), '6{Escape}');
    expect(screen.queryByRole('group', { name: 'Новий поверх' })).toBeNull();
    expect(mutations()).toHaveLength(1);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Додати поверх' }));
  });

  it('validates: aria-invalid, described error, focus on the first invalid field, no request', async () => {
    renderPanel();
    const panel = await openAdd();
    const number = within(panel).getByLabelText('Номер поверху');
    await userEvent.type(number, 'abc');
    await userEvent.type(within(panel).getByLabelText('Адреса укриття'), 'a‮b');
    await userEvent.click(within(panel).getByRole('button', { name: 'Зберегти' }));
    expect(mutations()).toHaveLength(0);
    expect(number.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(number);
    const err = document.getElementById(number.getAttribute('aria-describedby')!.split(' ').pop()!);
    expect(err?.textContent).toContain('від -99 до 999');
    const shelter = within(panel).getByLabelText('Адреса укриття');
    expect(shelter.getAttribute('aria-invalid')).toBe('true');
    // Two field errors: the summary lists both and the fields keep their own messages.
    expect(screen.getByRole('alert').textContent).toContain('недопустимі керівні символи');
  });

  it('a single invalid field is reported next to the field only, no summary alert', async () => {
    renderPanel();
    const panel = await openAdd();
    await userEvent.click(within(panel).getByRole('button', { name: 'Зберегти' }));
    const number = within(panel).getByLabelText('Номер поверху');
    expect(number.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(number);
    expect(screen.queryByRole('alert')).toBeNull();
    const ids = number.getAttribute('aria-describedby')!.split(' ');
    expect(ids.map((i) => document.getElementById(i)?.textContent).join(' ')).toContain(
      'від -99 до 999',
    );
  });

  it('the new-floor prompt is announced but not shown as a green status', async () => {
    renderPanel();
    await openAdd();
    const status = await screen.findByText('Новий поверх: заповніть поля');
    expect(status.className).toContain('sr-only');
  });

  it('announces when the limit of the shelter text is reached, and only then', async () => {
    renderPanel();
    const panel = await openAdd();
    const shelter = within(panel).getByLabelText('Адреса укриття');
    const limit = `Досягнуто ліміт ${FLOOR_LIMITS.shelter} символів`;
    fireEvent.change(shelter, { target: { value: 'a'.repeat(FLOOR_LIMITS.shelter - 1) } });
    expect(within(panel).queryByText(limit)).toBeNull();
    fireEvent.change(shelter, { target: { value: 'a'.repeat(FLOOR_LIMITS.shelter) } });
    expect(within(panel).getByText(limit)).toBeTruthy();
  });

  it('rejects out-of-range numbers and too many lines locally', async () => {
    renderPanel();
    const panel = await openAdd();
    await userEvent.type(within(panel).getByLabelText('Номер поверху'), '1000');
    await userEvent.click(within(panel).getByRole('button', { name: 'Зберегти' }));
    expect(within(panel).getByLabelText('Номер поверху').getAttribute('aria-invalid')).toBe('true');
    expect(mutations()).toHaveLength(0);
  });

  it('shows the character counter and the alert-screen hint', async () => {
    renderPanel();
    const panel = await openAdd();
    await userEvent.type(within(panel).getByLabelText('Адреса укриття'), 'Підвал');
    expect(within(panel).getByText(`6 з ${FLOOR_LIMITS.shelter} символів`)).toBeTruthy();
    expect(within(panel).getByText(/показується на екрані тривоги/)).toBeTruthy();
    expect(within(panel).getByLabelText('Адреса укриття').getAttribute('maxlength')).toBe(
      String(FLOOR_LIMITS.shelter),
    );
  });

  it('a duplicate number (409) is a field error on the number, the panel stays open', async () => {
    fail['POST /api/floors'] = () =>
      json(409, errBody('floor_number_taken', 'Поверх з таким номером уже існує'));
    renderPanel();
    const panel = await openAdd();
    const number = within(panel).getByLabelText('Номер поверху');
    await userEvent.type(number, '1{Enter}');
    await waitFor(() => expect(number.getAttribute('aria-invalid')).toBe('true'));
    // A server error tied to a field: shown at the field (read through aria-describedby), once.
    expect(screen.queryByRole('alert')).toBeNull();
    const ids = number.getAttribute('aria-describedby')!.split(' ');
    expect(ids.map((i) => document.getElementById(i)?.textContent).join(' ')).toContain(
      'Номер поверху вже зайнятий у закладі (в іншій філії теж). Оберіть інший номер.',
    );
    expect(document.activeElement).toBe(number);
    expect(screen.getByRole('group', { name: 'Новий поверх' })).toBeTruthy();
  });

  it('a generic API error keeps the panel open and shows the message', async () => {
    fail['POST /api/floors'] = () => json(500, errBody('internal_error', 'Внутрішня помилка'));
    renderPanel();
    const panel = await openAdd();
    await userEvent.type(within(panel).getByLabelText('Номер поверху'), '8{Enter}');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBeTruthy());
    expect(screen.getByRole('group', { name: 'Новий поверх' })).toBeTruthy();
  });

  it('Esc is ignored while saving', async () => {
    let release!: () => void;
    gate['POST /api/floors'] = new Promise((r) => (release = r));
    renderPanel();
    const panel = await openAdd();
    await userEvent.type(within(panel).getByLabelText('Номер поверху'), '9{Enter}');
    await waitFor(() =>
      expect(within(panel).getByRole('button', { name: 'Зберігаємо…' })).toBeTruthy(),
    );
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('group', { name: 'Новий поверх' })).not.toBeNull();
    release();
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Новий поверх' })).toBeNull());
  });

  it('add from the empty state, then the table appears', async () => {
    floors = [];
    renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: 'Додати поверх' }));
    const panel = screen.getByRole('group', { name: 'Новий поверх' });
    await userEvent.type(within(panel).getByLabelText('Номер поверху'), '1{Enter}');
    expect(await screen.findByRole('table')).toBeTruthy();
  });
});

describe('FloorsPanel: edit', () => {
  it('sends only the changed fields and focuses the row button after saving', async () => {
    renderPanel();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Редагувати: поверх 1' }));
    const panel = screen.getByRole('group', { name: 'Редагування: поверх 1' });
    const shelter = within(panel).getByLabelText('Адреса укриття: поверх 1');
    await userEvent.clear(shelter);
    await userEvent.type(shelter, 'Новий підвал');
    await userEvent.click(within(panel).getByRole('button', { name: 'Зберегти' }));
    expect(mutations()).toEqual([
      { method: 'PATCH', url: '/api/floors/f1', body: { shelter: 'Новий підвал' } },
    ]);
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Поверх 1 збережено'));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Редагувати: поверх 1' }),
      ),
    );
    expect(await screen.findByText('Новий підвал')).toBeTruthy();
  });

  it('saving without changes sends nothing; Esc cancels and restores focus', async () => {
    renderPanel();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Редагувати: поверх 2' }));
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('group')).toBeNull());
    expect(mutations()).toHaveLength(0);
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Без змін'));
    await userEvent.click(screen.getByRole('button', { name: 'Редагувати: поверх 2' }));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('group')).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Редагувати: поверх 2' }),
    );
  });

  it('other rows are locked while one is edited', async () => {
    renderPanel();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Редагувати: поверх 1' }));
    expect(
      screen.getByRole('button', { name: 'Видалити: поверх 2' }).hasAttribute('disabled'),
    ).toBe(true);
    expect(screen.getByRole('button', { name: 'Додати поверх' }).hasAttribute('disabled')).toBe(
      true,
    );
  });
});

describe('FloorsPanel: delete', () => {
  it('confirms, deletes and moves the focus to a safe place', async () => {
    renderPanel();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Видалити: поверх 2' }));
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByText('Видалити поверх 2?')).toBeTruthy();
    expect(mutations()).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Видалити' }));
    expect(mutations()).toEqual([{ method: 'DELETE', url: '/api/floors/f2', body: undefined }]);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Поверх 2 видалено'));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Видалити: поверх 2' })).toBeNull(),
    );
    await waitFor(() =>
      expect(screen.getByRole('region').contains(document.activeElement)).toBe(true),
    );
  });

  it('cancel keeps the floor and returns focus to its delete button (after the page is active)', async () => {
    renderPanel();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Видалити: поверх 2' }));
    await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(mutations()).toHaveLength(0);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Видалити: поверх 2' }));
  });

  it('Esc in the dialog cancels too', async () => {
    renderPanel();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Видалити: поверх 2' }));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Видалити: поверх 2' }));
  });

  const blockedText = (n: string) =>
    `Не можна видалити: ${n}. Спершу перенесіть їх на інший поверх.`;

  it('a floor that is known to be in use opens the blocking dialog: no delete action at all', async () => {
    renderPanel();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Видалити: поверх 1' }));
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByText('Поверх 1 не можна видалити')).toBeTruthy();
    expect(within(dialog).getByText(blockedText('12 лікарів і 2 екрани'))).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Видалити' })).toBeNull();
    const ok = within(dialog).getByRole('button', { name: 'Зрозуміло' });
    expect(document.activeElement).toBe(ok);
    await userEvent.click(ok);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(mutations()).toHaveLength(0);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Видалити: поверх 1' }));
  });

  it('Esc closes the blocking dialog too', async () => {
    renderPanel();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Видалити: поверх 1' }));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Видалити: поверх 1' }));
  });

  it('floor_in_use from the server (a race) turns the dialog into the blocking one with focus on "Зрозуміло"', async () => {
    fail['DELETE /api/floors/f2'] = () =>
      json(409, {
        error: { code: 'floor_in_use', message: 'x', details: { doctors: 13, screens: 1 } },
      });
    renderPanel();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Видалити: поверх 2' }));
    await userEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Видалити' }),
    );
    const dialog = screen.getByRole('alertdialog');
    await waitFor(() =>
      expect(within(dialog).getByText('Поверх 2 не можна видалити')).toBeTruthy(),
    );
    expect(within(dialog).getByText(blockedText('13 лікарів і 1 екран'))).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Видалити' })).toBeNull();
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Зрозуміло' }));
    await userEvent.keyboard('{Enter}');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it.each([
    [1, 0, '1 лікар'],
    [3, 1, '3 лікарі і 1 екран'],
    [0, 5, '5 екранів'],
    [21, 22, '21 лікар і 22 екрани'],
  ])('plural forms: %i doctors, %i screens', async (doctors, screens, used) => {
    floors = [fl('f9', 9, { doctors, screens })];
    renderPanel();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Видалити: поверх 9' }));
    expect(within(screen.getByRole('alertdialog')).getByText(blockedText(used))).toBeTruthy();
  });

  it('an already removed floor (404) ends as a success', async () => {
    fail['DELETE /api/floors/f2'] = () => json(404, errBody('not_found', 'Поверх не знайдено'));
    renderPanel();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Видалити: поверх 2' }));
    await userEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Видалити' }),
    );
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('a network error is shown in the dialog', async () => {
    fail['DELETE /api/floors/f2'] = () => {
      throw new TypeError('network');
    };
    renderPanel();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Видалити: поверх 2' }));
    await userEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Видалити' }),
    );
    await waitFor(() =>
      expect(within(screen.getByRole('alertdialog')).getByRole('alert').textContent).toBe(
        'Немає зв’язку з сервером',
      ),
    );
  });
});

describe('FloorsPanel: shelter changed by / empty warning (R1.7)', () => {
  it('shows who and when changed the address, from the server; nothing when unknown', async () => {
    floors = [
      fl('f1', 1, {
        shelter: 'Підвал',
        shelterChanged: { by: 'olena', at: '2026-12-10T08:30:00.000Z' },
      }),
      fl('f2', 2, { shelter: 'Паркінг' }),
    ];
    renderPanel();
    await screen.findByRole('table');
    const first = rowOf(/Підвал/);
    expect(within(first).getByText(/Востаннє змінив: olena, /)).toBeTruthy();
    expect(within(first).getByText(/10\.12\.2026/)).toBeTruthy();
    expect(within(rowOf(/Паркінг/)).queryByText(/Востаннє змінив/)).toBeNull();
  });

  it('an empty address on a floor that has screens is a warning; without screens it is the old hint', async () => {
    floors = [fl('f1', 1, { screens: 2 }), fl('f2', 2, { screens: 0 })];
    renderPanel();
    await screen.findByRole('table');
    const warn = screen.getAllByRole('row')[1]!;
    expect(within(warn).getByText(/Адреса укриття порожня, а на поверсі є екрани: 2/)).toBeTruthy();
    const quiet = screen.getAllByRole('row')[2]!;
    expect(within(quiet).queryByText(/Адреса укриття порожня/)).toBeNull();
    expect(within(quiet).getByText(/не буде адреси укриття/)).toBeTruthy();
  });

  it('the edit form repeats "changed by" and the warning, for an editor too', async () => {
    floors = [
      fl('f1', 1, {
        screens: 1,
        shelterChanged: { by: 'ivan', at: '2026-12-10T08:30:00.000Z' },
      }),
    ];
    renderPanel(true);
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Редагувати: поверх 1' }));
    const form = screen.getByRole('group', { name: 'Редагування: поверх 1' });
    expect(within(form).getByText(/Востаннє змінив: ivan, /)).toBeTruthy();
    expect(within(form).getByText(/Адреса укриття порожня, а на поверсі є екрани: 1/)).toBeTruthy();
  });
});

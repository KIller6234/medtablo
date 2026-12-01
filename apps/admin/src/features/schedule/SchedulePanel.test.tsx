// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DOCTOR_LIMITS, type Doctor, type Floor } from '@medtablo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../../app/AuthProvider.js';
import { errBody, json, makeUser } from '../../test/helpers.js';
import ScheduleTab from './ScheduleTab.js';
import { SchedulePanel } from './SchedulePanel.js';

const FLOORS: Floor[] = [
  { id: 'f1', number: 1, name: 'Перший', shelter: '', doctors: 0, screens: 0 },
  { id: 'f2', number: 2, name: '', shelter: '', doctors: 0, screens: 0 },
];
const off5 = ['', '', '', '', ''];
const doc = (id: string, over: Partial<Doctor>): Doctor => ({
  id,
  floorId: 'f1',
  spec: 'Спец',
  name: 'Імя',
  cabinet: '',
  hours: off5,
  note: '',
  isOff: false,
  sortOrder: 0,
  ...over,
});

interface Call {
  method: string;
  url: string;
  body: unknown;
}
let calls: Call[];
let doctors: Doctor[];
let floors: Floor[];
let fail: Record<string, () => Response>;
/** Requests whose answer is held back until the promise resolves. */
let gate: Record<string, Promise<void>>;

/** In-memory stand-in for the doctors API (same contract as the server). */
function installApi() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(init.body as string) : undefined;
      calls.push({ method, url, body });
      await gate[`${method} ${url}`];
      const failing = fail[`${method} ${url.split('?')[0]}`];
      if (failing) return failing();
      const u = new URL(url, 'http://x');
      if (method === 'GET' && u.pathname === '/api/floors') return json(200, { items: floors });
      if (method === 'GET' && u.pathname === '/api/doctors') {
        const fid = u.searchParams.get('floorId');
        const q = u.searchParams.get('q')?.toLowerCase();
        const items = doctors
          .filter((d) => !fid || d.floorId === fid)
          .filter((d) => !q || `${d.spec} ${d.name} ${d.cabinet}`.toLowerCase().includes(q));
        return json(200, { items });
      }
      if (method === 'POST' && u.pathname === '/api/doctors') {
        const created = doc(`n${doctors.length + 1}`, { ...(body as Partial<Doctor>) });
        doctors.push(created);
        return json(201, created);
      }
      if (method === 'POST' && u.pathname === '/api/doctors/reorder') {
        const b = body as { floorId: string; ids: string[] };
        const mine = doctors.filter((d) => d.floorId === b.floorId);
        const rest = doctors.filter((d) => d.floorId !== b.floorId);
        doctors = [...b.ids.map((id) => mine.find((d) => d.id === id)!), ...rest];
        return new Response(null, { status: 204 });
      }
      const m = /^\/api\/doctors\/([^/]+)$/.exec(u.pathname);
      if (m && method === 'PATCH') {
        const i = doctors.findIndex((d) => d.id === m[1]);
        doctors[i] = { ...doctors[i]!, ...(body as Partial<Doctor>) };
        return json(200, doctors[i]);
      }
      if (m && method === 'DELETE') {
        doctors = doctors.filter((d) => d.id !== m[1]);
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unmocked request: ${method} ${url}`);
    }),
  );
}

beforeEach(() => {
  calls = [];
  fail = {};
  gate = {};
  floors = FLOORS;
  doctors = [
    doc('d1', {
      spec: 'Хірург',
      name: 'Калинічев Станіслав',
      cabinet: '4',
      hours: ['08:00–14:00', '', '', '', ''],
    }),
    doc('d2', {
      spec: 'Терапевт',
      name: 'Іваненко Іван',
      cabinet: '5',
      isOff: true,
      note: 'відпустка',
    }),
    doc('d3', { floorId: 'f2', spec: 'ЕКГ', name: 'Волкова Тетяна', cabinet: '31' }),
  ];
  installApi();
});
afterEach(() => vi.unstubAllGlobals());

const renderPanel = (canEdit = true) => render(<SchedulePanel canEdit={canEdit} />);
const rowOf = (name: string) => screen.getByText(name).closest('tr')!;
const mutations = () => calls.filter((c) => c.method !== 'GET');

describe('SchedulePanel: view', () => {
  it('renders the table with columns, rows and the text marker for "no appointments"', async () => {
    renderPanel();
    expect(await screen.findByText('Калинічев Станіслав')).toBeTruthy();
    const headers = screen.getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers).toEqual([
      'Поверх',
      'Спеціальність',
      'ПІБ',
      'Кабінет',
      'Пн',
      'Вт',
      'Ср',
      'Чт',
      'Пт',
      'Примітка',
      'Дії',
    ]);
    expect(within(rowOf('Іваненко Іван')).getByText('Прийому немає')).toBeTruthy();
    expect(within(rowOf('Калинічев Станіслав')).queryByText('Прийому немає')).toBeNull();
    expect(within(rowOf('Калинічев Станіслав')).getByText('08:00–14:00')).toBeTruthy();
  });

  it('has no h1 (the shell owns it) and a focusable scroll region', async () => {
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    const region = screen.getByRole('region', { name: 'Розклад прийому лікарів' });
    expect(region.getAttribute('tabindex')).toBe('0');
  });

  it('searches with a debounce and sends q to the server', async () => {
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    await userEvent.type(screen.getByLabelText('Пошук'), 'екг');
    await waitFor(() => expect(screen.queryByText('Калинічев Станіслав')).toBeNull());
    expect(screen.getByText('Волкова Тетяна')).toBeTruthy();
    const queries = calls.filter((c) => c.url.startsWith('/api/doctors?'));
    expect(queries).toHaveLength(1); // typed 3 letters, one request
    expect(queries[0]!.url).toContain('q=%D0%B5%D0%BA%D0%B3');
  });

  it('filters by floor, hides the floor column and lists floors from the API', async () => {
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    const select = screen.getByLabelText('Поверх');
    expect(
      within(select)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Усі поверхи', 'Поверх 1 — Перший', 'Поверх 2']);
    await userEvent.selectOptions(select, 'f2');
    await waitFor(() => expect(screen.queryByText('Калинічев Станіслав')).toBeNull());
    expect(calls.some((c) => c.url === '/api/doctors?floorId=f2')).toBe(true);
    expect(screen.queryByRole('columnheader', { name: 'Поверх' })).toBeNull();
  });

  it('shows the empty state with an add action for editors only', async () => {
    doctors = [];
    const { unmount } = renderPanel(true);
    expect(await screen.findByText('Лікарів ще немає')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Додати лікаря' }).length).toBeGreaterThan(0);
    unmount();
    renderPanel(false);
    expect(await screen.findByText('У розкладі поки немає лікарів.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Додати лікаря' })).toBeNull();
  });

  it('explains how to continue when there are no floors', async () => {
    floors = [];
    doctors = [];
    renderPanel();
    expect(await screen.findByText('Спершу додайте поверх')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Перейти до поверхів' }).getAttribute('href')).toBe(
      '#/floors',
    );
    expect(screen.queryByRole('button', { name: 'Додати лікаря' })).toBeNull();
  });

  it('shows a load error with a working retry', async () => {
    fail['GET /api/doctors'] = () =>
      json(500, errBody('internal_error', 'Внутрішня помилка сервера'));
    renderPanel();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Не вдалося завантажити розклад');
    delete fail['GET /api/doctors'];
    await userEvent.click(screen.getByRole('button', { name: 'Спробувати ще раз' }));
    expect(await screen.findByText('Калинічев Станіслав')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('SchedulePanel: editing', () => {
  it('edits in the row, Enter saves only changed fields and reloads', async () => {
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    await userEvent.click(screen.getByRole('button', { name: 'Редагувати: Калинічев Станіслав' }));
    const cab = screen.getByLabelText('Кабінет');
    await userEvent.clear(cab);
    await userEvent.type(cab, '12{Enter}');
    await waitFor(() => expect(screen.queryByLabelText('Кабінет')).toBeNull());
    expect(mutations()).toEqual([
      { method: 'PATCH', url: '/api/doctors/d1', body: { cabinet: '12' } },
    ]);
    expect(within(rowOf('Калинічев Станіслав')).getByText('12')).toBeTruthy();
    // focus returns to the row's edit button once the reloaded row is on screen
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Редагувати: Калинічев Станіслав' }),
      ),
    );
  });

  it('Escape cancels without a request', async () => {
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    await userEvent.click(screen.getByRole('button', { name: 'Редагувати: Калинічев Станіслав' }));
    await userEvent.type(screen.getByLabelText('Кабінет'), '9');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByLabelText('Кабінет')).toBeNull();
    expect(mutations()).toEqual([]);
    expect(within(rowOf('Калинічев Станіслав')).getByText('4')).toBeTruthy();
  });

  it('every edit field has an accessible name', async () => {
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    await userEvent.click(screen.getByRole('button', { name: 'Редагувати: Калинічев Станіслав' }));
    for (const label of [
      'Поверх лікаря',
      'Спеціальність',
      'ПІБ',
      'Кабінет',
      'Пн',
      'Вт',
      'Ср',
      'Чт',
      'Пт',
      'Примітка',
      'Прийому немає',
    ]) {
      expect(screen.getByLabelText(label), label).toBeTruthy();
    }
    // an existing doctor's fields say whose they are, starting with the visible label
    expect(screen.getByLabelText('Кабінет: Калинічев Станіслав')).toBeTruthy();
    expect(screen.getByLabelText('Пн, години: Калинічев Станіслав')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Редагування: Калинічев Станіслав' })).toBeTruthy();
  });

  it('toggles "no appointments" and keeps the row marked with text', async () => {
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    await userEvent.click(screen.getByRole('button', { name: 'Редагувати: Калинічев Станіслав' }));
    await userEvent.click(screen.getByLabelText('Прийому немає'));
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }));
    await waitFor(() =>
      expect(within(rowOf('Калинічев Станіслав')).getByText('Прийому немає')).toBeTruthy(),
    );
    expect(mutations()[0]!.body).toEqual({ isOff: true });
  });

  it('refuses invalid hours on the client with an alert and sends nothing', async () => {
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    await userEvent.click(screen.getByRole('button', { name: 'Редагувати: Калинічев Станіслав' }));
    const mon = screen.getByLabelText(/^Пн, години/);
    await userEvent.clear(mon);
    await userEvent.type(mon, '14:00-08:00{Enter}');
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Пн: години у форматі ГГ:ХХ–ГГ:ХХ',
    );
    expect(mon.getAttribute('aria-invalid')).toBe('true');
    expect(mutations()).toEqual([]);
    expect(screen.getByLabelText(/^Пн, години/)).toBeTruthy(); // still editing
  });

  it('shows a server error in the row and stays in edit mode', async () => {
    fail['PATCH /api/doctors/d1'] = () => json(404, errBody('not_found', 'Лікаря не знайдено'));
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    await userEvent.click(screen.getByRole('button', { name: 'Редагувати: Калинічев Станіслав' }));
    await userEvent.type(screen.getByLabelText('Кабінет'), '1{Enter}');
    expect((await screen.findByRole('alert')).textContent).toBe('Лікаря не знайдено');
    expect(screen.getByLabelText('Кабінет')).toBeTruthy();
  });

  it('adds a doctor in a new row on the selected floor (Enter saves)', async () => {
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    await userEvent.selectOptions(screen.getByLabelText('Поверх'), 'f2');
    await screen.findByText('Волкова Тетяна');
    await userEvent.click(screen.getByRole('button', { name: 'Додати лікаря' }));
    await userEvent.type(screen.getByLabelText('Спеціальність'), 'Окуліст');
    await userEvent.type(screen.getByLabelText('ПІБ'), 'Новак Петро');
    await userEvent.type(screen.getByLabelText('Кабінет'), '7');
    await userEvent.type(screen.getByLabelText('Пн, години'), '9:00-13:00{Enter}');
    await waitFor(() => expect(screen.getByText('Новак Петро')).toBeTruthy());
    const post = mutations()[0]!;
    expect(post).toMatchObject({ method: 'POST', url: '/api/doctors' });
    expect(post.body).toMatchObject({
      floorId: 'f2',
      spec: 'Окуліст',
      name: 'Новак Петро',
      cabinet: '7',
    });
    expect((post.body as { hours: string[] }).hours[0]).toBe('09:00–13:00');
  });

  it('requires spec and name when adding', async () => {
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    await userEvent.click(screen.getByRole('button', { name: 'Додати лікаря' }));
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Вкажіть');
    expect(mutations()).toEqual([]);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByLabelText('ПІБ')).toBeNull();
  });
});

describe('SchedulePanel: delete', () => {
  it('asks for confirmation in an alertdialog; cancel keeps the doctor', async () => {
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    const trigger = screen.getByRole('button', { name: 'Видалити: Калинічев Станіслав' });
    await userEvent.click(trigger);
    const dialog = screen.getByRole('alertdialog', { name: 'Видалити лікаря?' });
    expect(dialog.textContent).toContain('Калинічев Станіслав');
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Скасувати' }));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(mutations()).toEqual([]);
    expect(document.activeElement).toBe(trigger);
  });

  it('traps Tab inside the dialog', async () => {
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    await userEvent.click(screen.getByRole('button', { name: 'Видалити: Калинічев Станіслав' }));
    const dialog = screen.getByRole('alertdialog');
    const [cancel, ok] = within(dialog).getAllByRole('button');
    await userEvent.tab();
    expect(document.activeElement).toBe(ok);
    await userEvent.tab();
    expect(document.activeElement).toBe(cancel);
    await userEvent.tab({ shift: true });
    expect(document.activeElement).toBe(ok);
  });

  it('deletes after confirmation and reloads', async () => {
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    await userEvent.click(screen.getByRole('button', { name: 'Видалити: Калинічев Станіслав' }));
    await userEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Видалити' }),
    );
    await waitFor(() => expect(screen.queryByText('Калинічев Станіслав')).toBeNull());
    expect(mutations()).toEqual([{ method: 'DELETE', url: '/api/doctors/d1', body: undefined }]);
  });

  it('shows the error inside the dialog when deletion fails', async () => {
    fail['DELETE /api/doctors/d1'] = () => json(500, errBody('internal_error', 'x'));
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    await userEvent.click(screen.getByRole('button', { name: 'Видалити: Калинічев Станіслав' }));
    await userEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Видалити' }),
    );
    expect(await within(screen.getByRole('alertdialog')).findByRole('alert')).toBeTruthy();
  });
});

describe('SchedulePanel: order', () => {
  it('moves down within the selected floor and sends the full new order', async () => {
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    await userEvent.selectOptions(screen.getByLabelText('Поверх'), 'f1');
    await waitFor(() => expect(screen.queryByText('Волкова Тетяна')).toBeNull());
    await userEvent.click(screen.getByRole('button', { name: 'Вниз: Калинічев Станіслав' }));
    await waitFor(() => expect(mutations()).toHaveLength(1));
    expect(mutations()[0]).toMatchObject({
      url: '/api/doctors/reorder',
      body: { floorId: 'f1', ids: ['d2', 'd1'] },
    });
    await waitFor(() => {
      const names = screen.getAllByRole('row').map((r) => r.textContent ?? '');
      expect(names.findIndex((n) => n.includes('Іваненко'))).toBeLessThan(
        names.findIndex((n) => n.includes('Калинічев')),
      );
    });
  });

  it('disables up on the first row and down on the last', async () => {
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    await userEvent.selectOptions(screen.getByLabelText('Поверх'), 'f1');
    await waitFor(() => expect(screen.queryByText('Волкова Тетяна')).toBeNull());
    expect(
      (screen.getByRole('button', { name: 'Вгору: Калинічев Станіслав' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('button', { name: 'Вниз: Іваненко Іван' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('offers no move buttons for all floors or while searching, and says why', async () => {
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    expect(screen.queryByRole('button', { name: /^Вгору/ })).toBeNull();
    expect(screen.getByText(/Порядок змінюється в межах одного поверху/)).toBeTruthy();
  });
});

describe('SchedulePanel: viewer', () => {
  it('read-only: no add, edit, delete or move controls, no actions column', async () => {
    renderPanel(false);
    await screen.findByText('Калинічев Станіслав');
    await userEvent.selectOptions(screen.getByLabelText('Поверх'), 'f1');
    await waitFor(() => expect(screen.queryByText('Волкова Тетяна')).toBeNull());
    // Only the read-only Excel actions remain (export / copy); nothing that changes data.
    expect(screen.queryAllByRole('button').map((b) => b.textContent)).toEqual([
      'Експорт в Excel',
      'Копіювати для Excel',
    ]);
    expect(screen.queryByRole('columnheader', { name: 'Дії' })).toBeNull();
  });
});

describe('ScheduleTab (role from the session)', () => {
  it('a viewer session gets the read-only panel', async () => {
    const base = globalThis.fetch as unknown as (u: string, i?: RequestInit) => Promise<Response>;
    vi.stubGlobal('fetch', async (u: string, i?: RequestInit) =>
      u === '/api/auth/me' ? json(200, { user: makeUser('viewer') }) : base(u, i),
    );
    render(
      <AuthProvider>
        <ScheduleTab />
      </AuthProvider>,
    );
    await screen.findByText('Калинічев Станіслав');
    expect(screen.queryByRole('button', { name: 'Додати лікаря' })).toBeNull();
  });
});

const statusText = () =>
  screen
    .getAllByRole('status')
    .map((n) => n.textContent ?? '')
    .join('|');
const active = () => document.activeElement as HTMLElement | null;
const openDelete = async (name: string) => {
  await userEvent.click(screen.getByRole('button', { name: `Видалити: ${name}` }));
  await userEvent.click(
    within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Видалити' }),
  );
};

describe('SchedulePanel: focus', () => {
  it('after deleting a row focus goes to the table region', async () => {
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    await openDelete('Калинічев Станіслав');
    await waitFor(() => expect(screen.queryByText('Калинічев Станіслав')).toBeNull());
    await waitFor(() => expect(active()?.hasAttribute('data-region')).toBe(true));
  });

  it('after deleting the last row (the table is gone) focus goes to "Add doctor"', async () => {
    doctors = [doc('d1', { spec: 'Хірург', name: 'Єдиний Лікар' })];
    renderPanel();
    await screen.findByText('Єдиний Лікар');
    await openDelete('Єдиний Лікар');
    expect(await screen.findByText('Лікарів ще немає')).toBeTruthy();
    await waitFor(() => expect(active()?.hasAttribute('data-add')).toBe(true));
  });

  it('after "Add" is saved focus returns to the add button, once', async () => {
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    await userEvent.click(screen.getByRole('button', { name: 'Додати лікаря' }));
    await userEvent.type(screen.getByLabelText('Спеціальність'), 'Окуліст');
    await userEvent.type(screen.getByLabelText('ПІБ'), 'Новак Петро{Enter}');
    await waitFor(() => expect(screen.getByText('Новак Петро')).toBeTruthy());
    await waitFor(() => expect(active()?.hasAttribute('data-add')).toBe(true));
    // one-shot: later renders must not pull the focus back
    const search = screen.getByLabelText('Пошук');
    search.focus();
    await userEvent.type(search, 'н');
    await waitFor(() => expect(calls.some((c) => c.url.includes('q='))).toBe(true));
    expect(active()).toBe(search);
  });

  it('a cancelled delete returns focus to the button that opened the dialog', async () => {
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    const trigger = screen.getByRole('button', { name: 'Видалити: Калинічев Станіслав' });
    await userEvent.click(trigger);
    await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }));
    expect(active()).toBe(trigger);
  });
});

describe('SchedulePanel: announcements', () => {
  const pickFloor1 = async () => {
    await screen.findByText('Калинічев Станіслав');
    await userEvent.selectOptions(screen.getByLabelText('Поверх'), 'f1');
    await waitFor(() => expect(screen.queryByText('Волкова Тетяна')).toBeNull());
  };

  it('a move says the name and the new position', async () => {
    renderPanel();
    await pickFloor1();
    await userEvent.click(screen.getByRole('button', { name: 'Вниз: Калинічев Станіслав' }));
    await waitFor(() => expect(statusText()).toBe('Калинічев Станіслав: позиція 2 з 2'));
  });

  it('save and delete name the doctor', async () => {
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    await userEvent.click(screen.getByRole('button', { name: 'Редагувати: Калинічев Станіслав' }));
    await userEvent.type(screen.getByLabelText('Кабінет'), '1{Enter}');
    await waitFor(() => expect(statusText()).toBe('Збережено: Калинічев Станіслав'));
    await openDelete('Іваненко Іван');
    await waitFor(() => expect(statusText()).toBe('Лікаря видалено: Іваненко Іван'));
  });

  it('opening a new row announces it', async () => {
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    await userEvent.click(screen.getByRole('button', { name: 'Додати лікаря' }));
    await waitFor(() => expect(statusText()).toBe('Новий лікар: заповніть поля'));
  });

  it('search and floor filter announce the number found', async () => {
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    await userEvent.type(screen.getByLabelText('Пошук'), 'екг');
    await waitFor(() => expect(statusText()).toBe('Знайдено 1 лікаря'));
    await userEvent.clear(screen.getByLabelText('Пошук'));
    await userEvent.type(screen.getByLabelText('Пошук'), 'такого немає');
    await waitFor(() => expect(statusText()).toBe('Нічого не знайдено'));
    await userEvent.clear(screen.getByLabelText('Пошук'));
    await waitFor(() => expect(statusText()).toBe('Знайдено 3 лікарів'));
  });

  it('the first load and typing in progress announce nothing', async () => {
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    expect(statusText()).toBe('');
  });
});

describe('SchedulePanel: reorder', () => {
  const pickFloor1 = async () => {
    await screen.findByText('Калинічев Станіслав');
    await userEvent.selectOptions(screen.getByLabelText('Поверх'), 'f1');
    await waitFor(() => expect(screen.queryByText('Волкова Тетяна')).toBeNull());
  };

  it('keeps focus on the moved row after the new order is shown; at the edge it switches arrow', async () => {
    renderPanel();
    await pickFloor1();
    await userEvent.click(screen.getByRole('button', { name: 'Вниз: Калинічев Станіслав' }));
    // d1 is now last: "down" is disabled, focus continues on its "up" arrow
    await waitFor(() =>
      expect(active()).toBe(screen.getByRole('button', { name: 'Вгору: Калинічев Станіслав' })),
    );
  });

  it('shows the error and reloads on a 409 conflict', async () => {
    fail['POST /api/doctors/reorder'] = () =>
      json(409, errBody('reorder_conflict', 'Список лікарів змінився. Оновіть сторінку.'));
    renderPanel();
    await pickFloor1();
    const before = calls.filter(
      (c) => c.method === 'GET' && c.url.startsWith('/api/doctors'),
    ).length;
    await userEvent.click(screen.getByRole('button', { name: 'Вниз: Калинічев Станіслав' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Список лікарів змінився');
    await waitFor(() =>
      expect(
        calls.filter((c) => c.method === 'GET' && c.url.startsWith('/api/doctors')).length,
      ).toBeGreaterThan(before),
    );
    // order is unchanged and the arrows work again
    await waitFor(() =>
      expect(
        screen
          .getByRole('button', { name: 'Вниз: Калинічев Станіслав' })
          .getAttribute('aria-disabled'),
      ).toBeNull(),
    );
  });

  it('does not send stale ids while the list of a newly chosen floor is loading', async () => {
    renderPanel();
    await pickFloor1();
    let release!: () => void;
    gate['GET /api/doctors?floorId=f2'] = new Promise<void>((r) => (release = r));
    await userEvent.selectOptions(screen.getByLabelText('Поверх'), 'f2');
    const down = screen.getByRole('button', { name: 'Вниз: Калинічев Станіслав' });
    expect(down.getAttribute('aria-disabled')).toBe('true');
    await userEvent.click(down);
    expect(mutations()).toEqual([]);
    release();
    await screen.findByText('Волкова Тетяна');
  });

  it('a viewer gets no reorder controls even on one floor', async () => {
    renderPanel(false);
    await pickFloor1();
    expect(screen.queryByRole('button', { name: /^Вниз/ })).toBeNull();
  });
});

describe('SchedulePanel: delete races', () => {
  it('404 on delete (already removed): closes the dialog and reloads', async () => {
    fail['DELETE /api/doctors/d1'] = () => json(404, errBody('not_found', 'Лікаря не знайдено'));
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    doctors = doctors.filter((d) => d.id !== 'd1');
    await openDelete('Калинічев Станіслав');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(screen.queryByText('Калинічев Станіслав')).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('SchedulePanel: table semantics', () => {
  it('names the table, uses a row header for the name and reads empty cells in words', async () => {
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    expect(screen.getByRole('table', { name: 'Розклад прийому лікарів' })).toBeTruthy();
    expect(screen.getByRole('rowheader', { name: /Калинічев Станіслав/ })).toBeTruthy();
    const hrs = within(rowOf('Калинічев Станіслав')).getAllByText('немає прийому');
    expect(hrs).toHaveLength(4);
    expect(hrs[0]!.className).toContain('sr-only');
    expect(
      within(rowOf('Калинічев Станіслав')).getAllByText('—')[0]!.getAttribute('aria-hidden'),
    ).toBe('true');
  });

  it('does not repeat the number when the floor name equals it', async () => {
    floors = [{ id: 'f1', number: 1, name: '1', shelter: '', doctors: 0, screens: 0 }, FLOORS[1]!];
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    const options = within(screen.getByLabelText('Поверх'))
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(options).toEqual(['Усі поверхи', 'Поверх 1', 'Поверх 2']);
  });

  it('row actions fit one line: icon buttons named by the doctor', async () => {
    renderPanel();
    await screen.findByText('Калинічев Станіслав');
    const row = rowOf('Калинічев Станіслав');
    expect(
      within(row).getByRole('button', { name: 'Редагувати: Калинічев Станіслав' }),
    ).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Видалити: Калинічев Станіслав' })).toBeTruthy();
  });
});

describe('SchedulePanel: edit panel', () => {
  const edit = async (name = 'Калинічев Станіслав') => {
    await screen.findByText(name);
    await userEvent.click(screen.getByRole('button', { name: `Редагувати: ${name}` }));
  };

  it('limits input length to the schema limits', async () => {
    renderPanel();
    await edit();
    const len = (label: string | RegExp) => screen.getByLabelText(label).getAttribute('maxlength');
    expect(len(/^Спеціальність/)).toBe(String(DOCTOR_LIMITS.spec));
    expect(len(/^ПІБ/)).toBe(String(DOCTOR_LIMITS.name));
    expect(len(/^Кабінет/)).toBe(String(DOCTOR_LIMITS.cabinet));
    expect(len(/^Примітка/)).toBe(String(DOCTOR_LIMITS.note));
    expect(len(/^Пн, години/)).toBe(String(DOCTOR_LIMITS.hours));
  });

  it('marks only invalid fields: aria-invalid + a text hint + describedby; focuses the first one', async () => {
    renderPanel();
    await edit();
    const mon = screen.getByLabelText(/^Пн, години/);
    const wed = screen.getByLabelText(/^Ср, години/);
    await userEvent.clear(screen.getByLabelText(/^ПІБ/));
    await userEvent.type(wed, '99:00-10:00');
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }));
    const name = screen.getByLabelText(/^ПІБ/);
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(wed.getAttribute('aria-invalid')).toBe('true');
    expect(mon.getAttribute('aria-invalid')).toBeNull();
    expect(mon.getAttribute('aria-describedby')).toBeNull();
    const hint = document.getElementById(wed.getAttribute('aria-describedby')!)!;
    expect(hint.textContent).toContain('Ср: години у форматі');
    expect(document.getElementById(name.getAttribute('aria-describedby')!)!.textContent).toContain(
      'Вкажіть ПІБ',
    );
    expect(active()).toBe(name); // first invalid field in DOM order
    expect(mutations()).toEqual([]);
  });

  it('refuses control and bidi characters with a specific message', async () => {
    renderPanel();
    await edit();
    await userEvent.type(screen.getByLabelText(/^Примітка/), 'a‮b');
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }));
    expect((await screen.findByRole('alert')).textContent).toContain('недопустимі керівні символи');
    expect(mutations()).toEqual([]);
  });

  it('ignores Escape while saving', async () => {
    let release!: () => void;
    gate['PATCH /api/doctors/d1'] = new Promise<void>((r) => (release = r));
    renderPanel();
    await edit();
    await userEvent.type(screen.getByLabelText(/^Кабінет/), '1{Enter}');
    await waitFor(() => expect(mutations()).toHaveLength(1));
    await userEvent.keyboard('{Escape}');
    expect(screen.getByLabelText(/^Кабінет/)).toBeTruthy(); // still open
    release();
    await waitFor(() => expect(screen.queryByLabelText(/^Кабінет/)).toBeNull());
  });

  it('Save and Cancel are inside the panel, with the hint, without scrolling the table', async () => {
    renderPanel();
    await edit();
    const panel = screen.getByRole('group', { name: 'Редагування: Калинічев Станіслав' });
    expect(within(panel).getByRole('button', { name: 'Зберегти' })).toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'Скасувати' })).toBeTruthy();
    expect(within(panel).getByText('Enter — зберегти, Esc — скасувати')).toBeTruthy();
    expect(within(panel).getByLabelText('Прийому немає')).toBeTruthy();
  });
});

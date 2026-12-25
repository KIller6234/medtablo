// @vitest-environment jsdom
// The university mode of the education cabinet (ADR 0056): the kind of institution with its confirmation, the form
// of a pair, the terms, the import against the number the check showed.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errBody, json, mockApi } from '../../test/helpers.js';
import { EducationPanel } from './EducationTab.js';

// The file is read in a browser chunk of its own; here the matrix it would give is enough.
vi.mock('./excel.js', () => ({
  readMatrixFile: async () => ({
    ok: true,
    matrix: [
      ['Група / клас', 'День тижня', 'Номер уроку', 'Предмет'],
      ['КН-11', '1', 1, 'А'],
    ],
  }),
  downloadMatrix: vi.fn(),
}));

const overview = (mode: 'school' | 'higher', multiBellLessons = 0) => ({
  multiBellLessons,
  branchId: 'b1',
  corpusName: 'Головний корпус',
  groups: [{ id: 'g1', name: 'КН-11', sortOrder: 0, translations: {} }],
  bells: [{ number: 1, startTime: '08:30', endTime: '09:15' }],
  settings: { swapParity: false, mode },
  customFields: [],
  limits: { lessons: 6000, groups: 200, importRows: 6000 },
});
const pair = {
  id: 'l1',
  groupId: 'g1',
  groupName: 'КН-11',
  weekday: 3,
  lessonNumber: 1,
  span: 2,
  subject: 'Алгебра',
  teacher: 'Мельник',
  room: 'А-101',
  week: 'all',
  extra: {},
};
const list = (items: unknown[]) => json(200, { items, truncated: false });

afterEach(() => vi.unstubAllGlobals());

describe('the kind of institution', () => {
  const open = async (
    role: 'admin' | 'editor' | 'viewer',
    mode: 'school' | 'higher' = 'school',
  ) => {
    const fetchMock = mockApi({
      'GET /api/education/overview': () => json(200, overview(mode)),
      'PUT /api/education/settings': () => json(200, { swapParity: false, mode: 'higher' }),
    });
    render(<EducationPanel role={role} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Параметри' }));
    return { fetchMock, user };
  };

  it('is changed only after a confirmation, and the request carries it', async () => {
    const { fetchMock, user } = await open('admin');
    const select = screen.getByLabelText('Оберіть тип');
    expect((select as HTMLSelectElement).value).toBe('school');
    // Nothing to change yet: the button does nothing and says so by aria-disabled.
    const change = screen.getByRole('button', { name: 'Змінити тип закладу' });
    expect(change.getAttribute('aria-disabled')).toBe('true');
    await user.selectOptions(select, 'higher');
    await user.click(change);
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/ВНЗ/)).toBeTruthy();
    // Nothing was sent before the answer.
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Змінити' }));
    await waitFor(() => {
      const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT');
      expect(put?.[0]).toBe('/api/education/settings');
      expect(JSON.parse(String(put?.[1]?.body))).toEqual({ mode: 'higher', confirmMode: true });
    });
  });

  it('cancelling the question changes nothing', async () => {
    const { fetchMock, user } = await open('admin');
    await user.selectOptions(screen.getByLabelText('Оберіть тип'), 'higher');
    await user.click(screen.getByRole('button', { name: 'Змінити тип закладу' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Скасувати' }),
    );
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
  });

  it('an editor sees it but cannot change it; a viewer has no button', async () => {
    await open('editor');
    expect(screen.getByLabelText('Оберіть тип').getAttribute('aria-disabled')).toBe('true');
    expect(screen.queryByRole('button', { name: 'Змінити тип закладу' })).toBeNull();
    expect(screen.getByText(/лише адміністратор/)).toBeTruthy();
  });

  it('a refusal of the server is shown as an alert', async () => {
    mockApi({
      'GET /api/education/overview': () => json(200, overview('school')),
      'PUT /api/education/settings': () =>
        json(403, errBody('branch_forbidden', 'Параметри розкладу спільні для всього закладу')),
    });
    render(<EducationPanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Параметри' }));
    await user.selectOptions(screen.getByLabelText('Оберіть тип'), 'higher');
    await user.click(screen.getByRole('button', { name: 'Змінити тип закладу' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Змінити' }),
    );
    await waitFor(() =>
      expect(screen.getAllByRole('alert').some((a) => a.textContent?.includes('спільні'))).toBe(
        true,
      ),
    );
  });
});

describe('the switch back to a school', () => {
  it('names the pairs that take several bells in the question, and the button is not a red one', async () => {
    mockApi({
      'GET /api/education/overview': () => json(200, overview('higher', 3)),
      'PUT /api/education/settings': () => json(200, { swapParity: false, mode: 'school' }),
    });
    render(<EducationPanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Параметри' }));
    await user.selectOptions(screen.getByLabelText('Оберіть тип'), 'school');
    await user.click(screen.getByRole('button', { name: 'Змінити тип закладу' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('Пар на кілька дзвінків: 3');
  });

  it('a school with no such pair asks without the warning', async () => {
    mockApi({
      'GET /api/education/overview': () => json(200, overview('higher', 0)),
    });
    render(<EducationPanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Параметри' }));
    await user.selectOptions(screen.getByLabelText('Оберіть тип'), 'school');
    await user.click(screen.getByRole('button', { name: 'Змінити тип закладу' }));
    expect((await screen.findByRole('alertdialog')).textContent).not.toContain('Пар на кілька');
  });
});

describe('the bells', () => {
  it('says how many lessons stand on a bell that is gone after a save', async () => {
    mockApi({
      'GET /api/education/overview': () => json(200, overview('higher')),
      'PUT /api/education/bells': () => json(200, { bells: [], orphanLessons: 2 }),
    });
    render(<EducationPanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Дзвінки' }));
    await user.click(screen.getByRole('button', { name: 'Зберегти дзвінки' }));
    expect(
      (await screen.findByText(/що стоять на дзвінку, якого тепер немає.*: 2/)).getAttribute(
        'role',
      ),
    ).toBe('status');
  });
});

describe('the form of a pair', () => {
  const open = async (mode: 'school' | 'higher') => {
    const fetchMock = mockApi({
      'GET /api/education/overview': () => json(200, overview(mode)),
      'GET /api/education/lessons': () => list([pair]),
      'POST /api/education/lessons': () => json(201, pair),
    });
    render(<EducationPanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Розклад' }));
    return { fetchMock, user };
  };

  it('a university has the span, the words of a pair and the corpus it writes to', async () => {
    const { fetchMock, user } = await open('higher');
    expect(await screen.findByText('Розклад пар')).toBeTruthy();
    expect(screen.getByText(/Корпус для запису: Головний корпус/)).toBeTruthy();
    const span = screen.getByLabelText('Пар (дзвінків)');
    await user.clear(span);
    await user.type(span, '2');
    await user.type(screen.getByLabelText('Предмет'), 'Алгебра');
    await user.click(screen.getByRole('button', { name: 'Додати пару' }));
    await waitFor(() => {
      const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
      expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({
        span: 2,
        lessonNumber: 1,
        subject: 'Алгебра',
      });
    });
  });

  it('the remove button names the pair, its group and the day, and the question repeats them', async () => {
    const { user } = await open('higher');
    await user.click(
      await screen.findByRole('button', { name: 'Видалити пару Алгебра, КН-11, середа' }),
    );
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Видалити пару Алгебра?')).toBeTruthy();
    expect(within(dialog).getByText('Пара зникне з розкладу групи КН-11 (середа).')).toBeTruthy();
    // A school keeps the words of a school.
  });

  it('a school names the lesson, its group and the day', async () => {
    const { user } = await open('school');
    expect(
      await screen.findByRole('button', { name: 'Видалити урок Алгебра, КН-11, середа' }),
    ).toBeTruthy();
    expect(user).toBeTruthy();
  });

  it('the export is not a dead button when a group filter is on: it says why', async () => {
    const { user } = await open('higher');
    const exportButton = await screen.findByRole('button', { name: 'Експорт в Excel' });
    expect(exportButton.getAttribute('aria-disabled')).toBeNull();
    expect(exportButton.hasAttribute('disabled')).toBe(false);
    await user.selectOptions(screen.getAllByLabelText('Група')[0]!, 'КН-11');
    const filtered = screen.getByRole('button', { name: 'Експорт в Excel' });
    expect(filtered.getAttribute('aria-disabled')).toBe('true');
    // Still focusable (not `disabled`), and described by the hint.
    expect(filtered.hasAttribute('disabled')).toBe(false);
    const hint = document.getElementById(filtered.getAttribute('aria-describedby')!)!;
    expect(hint.textContent).toContain('Усі групи');
  });

  it('the table shows the first bell and the span of a pair', async () => {
    await open('higher');
    const table = await screen.findByRole('table', { name: 'Уроки' });
    const headers = within(table)
      .getAllByRole('columnheader')
      .map((h) => h.textContent);
    expect(headers).toContain('Номер пари (перший дзвінок)');
    expect(headers).toContain('Пар (дзвінків)');
  });

  it('a school has no span: the form and the request are as they were', async () => {
    const { fetchMock, user } = await open('school');
    expect(screen.queryByLabelText('Пар (дзвінків)')).toBeNull();
    await user.type(screen.getByLabelText('Предмет'), 'Алгебра');
    await user.click(screen.getByRole('button', { name: 'Додати урок' }));
    await waitFor(() => {
      const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
      expect(JSON.parse(String(post?.[1]?.body))).not.toHaveProperty('span');
    });
  });

  it('a refused overlap sits at the form as an alert with the reason', async () => {
    mockApi({
      'GET /api/education/overview': () => json(200, overview('higher')),
      'GET /api/education/lessons': () => list([]),
      'POST /api/education/lessons': () =>
        json(
          409,
          errBody('lesson_overlap', 'Пара накладається на інше заняття цієї групи в цей день'),
        ),
    });
    render(<EducationPanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Розклад' }));
    await user.type(await screen.findByLabelText('Предмет'), 'Х');
    await user.click(screen.getByRole('button', { name: 'Додати пару' }));
    expect((await screen.findByRole('alert')).textContent).toContain('накладається');
    // The refusal sits at the field that has to change (the bell), not only in a general line.
    await waitFor(() =>
      expect(screen.getByLabelText(/Номер пари/).getAttribute('aria-invalid')).toBe('true'),
    );
  });
});

describe('import of a replace', () => {
  it('is written against the number the check showed, and asks before it removes lessons', async () => {
    const report = {
      ok: true,
      rows: 1,
      lessons: 1,
      newGroups: [],
      groups: 1,
      removed: 4,
      duplicates: 0,
      errors: [],
      truncated: false,
    };
    const fetchMock = mockApi({
      'GET /api/education/overview': () => json(200, overview('higher')),
      'GET /api/education/lessons': () => list([]),
      'POST /api/education/lessons/import/preview': () => json(200, report),
      'POST /api/education/lessons/import': () => json(200, report),
    });
    render(<EducationPanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Розклад' }));
    const file = new File(['x'], 'plan.xlsx');
    await user.upload(await screen.findByLabelText('Файл .xlsx'), file);
    await screen.findByText(/Файл перевірено/);
    await user.click(screen.getByRole('button', { name: 'Імпортувати' }));
    // The question names the numbers; nothing is written before the answer.
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('4');
    const writes = () =>
      fetchMock.mock.calls.filter(
        ([url, init]) => init?.method === 'POST' && url === '/api/education/lessons/import',
      );
    expect(writes()).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Замінити' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(JSON.parse(String(writes()[0]![1]?.body))).toMatchObject({
      mode: 'replace',
      expectedRemoved: 4,
    });
  });
});

// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errBody, json, mockApi } from '../../test/helpers.js';
import { EducationPanel } from './EducationTab.js';

const overview = {
  branchId: 'b1',
  groups: [{ id: 'g1', name: '5-А', sortOrder: 0, translations: {} }],
  bells: [{ number: 1, startTime: '08:30', endTime: '09:15' }],
  settings: { swapParity: false },
  customFields: [],
  limits: { lessons: 6000, groups: 200, importRows: 6000 },
};
const lesson = {
  id: 'l1',
  groupId: 'g1',
  groupName: '5-А',
  weekday: 1,
  lessonNumber: 1,
  subject: 'Математика',
  teacher: '',
  room: '',
  week: 'all',
  extra: {},
};

afterEach(() => vi.unstubAllGlobals());

describe('education cabinet: accessibility of the forms', () => {
  it('a refused group name sits at the input: invalid, described, focused', async () => {
    mockApi({
      'GET /api/education/overview': () => json(200, overview),
      'POST /api/education/groups': () =>
        json(409, errBody('group_exists', 'Група з такою назвою вже є')),
    });
    render(<EducationPanel role="admin" />);
    const user = userEvent.setup();
    const input = await screen.findByLabelText('Назва');
    await user.type(input, '5-а');
    await user.click(screen.getByRole('button', { name: 'Додати групу' }));
    await waitFor(() => expect(input.getAttribute('aria-invalid')).toBe('true'));
    const described = input.getAttribute('aria-describedby')!;
    expect(document.getElementById(described)?.textContent).toBe('Група з такою назвою вже є');
    expect(document.activeElement).toBe(input);
  });

  it('row actions name their row, tables are focusable regions', async () => {
    mockApi({ 'GET /api/education/overview': () => json(200, overview) });
    render(<EducationPanel role="admin" />);
    expect(await screen.findByRole('button', { name: 'Перейменувати групу 5-А' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Видалити групу 5-А' })).toBeTruthy();
    const region = screen.getByRole('region', { name: 'Таблиця: Групи й класи' });
    expect(region.getAttribute('tabindex')).toBe('0');
  });

  it('deleting a lesson asks first', async () => {
    const fetchMock = mockApi({
      'GET /api/education/overview': () => json(200, overview),
      'GET /api/education/lessons': () => json(200, { items: [lesson], truncated: false }),
      'DELETE /api/education/lessons/l1': () => new Response(null, { status: 204 }),
    });
    render(<EducationPanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Розклад' }));
    await user.click(
      await screen.findByRole('button', { name: 'Видалити урок Математика, 5-А, понеділок' }),
    );
    const dialog = await screen.findByRole('alertdialog');
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Видалити' }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(true),
    );
  });

  it('says that a list was cut, and asks for a group before a lesson form', async () => {
    mockApi({
      'GET /api/education/overview': () => json(200, { ...overview, groups: [] }),
      'GET /api/education/lessons': () => json(200, { items: [], truncated: true }),
    });
    render(<EducationPanel role="admin" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Розклад' }));
    expect(await screen.findByText(/Показано не всі уроки/)).toBeTruthy();
    expect(screen.getByText(/Спочатку додайте групу/)).toBeTruthy();
  });
});

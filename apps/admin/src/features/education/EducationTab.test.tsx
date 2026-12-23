// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { json, mockApi } from '../../test/helpers.js';
import { EducationPanel } from './EducationTab.js';

const overview = {
  branchId: 'b1',
  groups: [{ id: 'g1', name: '5-А', sortOrder: 0, translations: {} }],
  bells: [{ number: 1, startTime: '08:30', endTime: '09:15' }],
  settings: { swapParity: false },
  customFields: [],
  limits: { lessons: 6000, groups: 200, importRows: 6000 },
};

afterEach(() => vi.unstubAllGlobals());

describe('EducationTab', () => {
  it('lists the groups and creates one', async () => {
    const fetchMock = mockApi({
      'GET /api/education/overview': () => json(200, overview),
      'POST /api/education/groups': () =>
        json(201, { id: 'g2', name: '5-Б', sortOrder: 1, translations: {} }),
    });
    renderTab('admin');
    expect(await screen.findByText('5-А')).toBeTruthy();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Назва'), '5-Б');
    await user.click(screen.getByRole('button', { name: 'Додати групу' }));
    await waitFor(() => {
      const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
      expect(post?.[0]).toBe('/api/education/groups');
      expect(JSON.parse(String(post?.[1]?.body))).toEqual({ name: '5-Б' });
    });
  });

  it('hides every write control for a viewer', async () => {
    mockApi({ 'GET /api/education/overview': () => json(200, overview) });
    renderTab('viewer');
    expect(await screen.findByText('5-А')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Додати групу' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Видалити' })).toBeNull();
    expect(screen.getByText('У вас права лише на перегляд.')).toBeTruthy();
  });

  it('shows a notice when the product is not available', async () => {
    mockApi({
      'GET /api/education/overview': () =>
        json(403, { error: { code: 'product_not_available', message: 'x' } }),
    });
    renderTab('admin');
    expect((await screen.findByRole('alert')).textContent).toContain('недоступний');
  });
});

function renderTab(role: 'admin' | 'viewer') {
  render(<EducationPanel role={role} />);
}

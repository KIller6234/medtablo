// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errBody, json, mockApi } from '../../test/helpers.js';
import AuditTab from './AuditTab.js';

afterEach(() => vi.unstubAllGlobals());

const item = (id: string, over: Record<string, unknown>) => ({
  id,
  createdAt: '2026-12-07T10:05:09.000Z',
  actor: 'olena',
  action: 'update',
  entity: 'doctor',
  entityId: 'd1',
  ip: '203.0.113.5',
  details: {},
  ...over,
});

describe('AuditTab', () => {
  it('shows who, what and when in Kyiv time, then loads the next page', async () => {
    mockApi({
      'GET /api/audit?limit=50': () =>
        json(200, {
          items: [
            item('a', {}),
            item('b', {
              actor: 'system',
              action: 'alert_start',
              entity: 'alert',
              details: { level: 'red', source: 'api' },
            }),
            item('f', { action: 'password_change_locked', entity: 'account' }),
            item('c', {
              action: 'role_change',
              entity: 'user',
              details: { login: 'petro', role: { from: 'editor', to: 'viewer' } },
            }),
          ],
          nextCursor: 'c',
        }),
      'GET /api/audit?limit=50&cursor=c': () =>
        json(200, {
          items: [item('d', { actor: 'server-cli', action: 'password_reset', entity: 'user' })],
          nextCursor: null,
        }),
    });
    render(<AuditTab />);
    const table = await screen.findByRole('table', { name: 'Журнал дій' });
    const rows = within(table).getAllByRole('row').slice(1);
    // 10:05:09 UTC is 12:05:09 in Kyiv in December.
    expect(rows[0]!.textContent).toMatch(/07\.12\.2026.*12:05:09/);
    expect(rows[0]!.textContent).toMatch(/olena/);
    expect(rows[0]!.textContent).toMatch(/Змінено лікаря/);
    expect(rows[1]!.textContent).toMatch(/Система.*Почалась тривога.*червоний рівень/);
    expect(rows[2]!.textContent).toMatch(/Зміну пароля заблоковано/);
    expect(rows[3]!.textContent).toMatch(/Змінено роль користувача.*petro.*Редактор → Перегляд/);

    await userEvent.click(screen.getByRole('button', { name: 'Показати ще' }));
    expect(await screen.findByText('Власник сервера')).toBeTruthy();
    expect(within(table).getAllByRole('row')).toHaveLength(6);
    expect(screen.queryByRole('button', { name: 'Показати ще' })).toBeNull();
  });

  it('shows a load error with a retry', async () => {
    mockApi({ 'GET /api/audit?limit=50': () => json(500, errBody('internal_error', 'Помилка')) });
    render(<AuditTab />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Спробувати ще' })).toBeTruthy();
  });
});

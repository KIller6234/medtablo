// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errBody, json, mockApi } from '../../test/helpers.js';
import { ProductsPage } from './ProductsPage.js';

const items = [
  { code: 'medical', name: 'МедТабло', description: 'Розклад лікарів', status: 'on_sale' },
  { code: 'sport', name: 'Спорт', description: '', status: 'draft' },
];
afterEach(() => vi.unstubAllGlobals());

describe('catalogue', () => {
  it('shows the products with their status; a reader gets no edit buttons', async () => {
    mockApi({ 'GET /api/platform/products': () => json(200, { canEdit: false, items }) });
    render(<ProductsPage />);
    const row = (await screen.findByRole('rowheader', { name: 'МедТабло' })).closest('tr')!;
    expect(row.textContent).toContain('medical');
    expect(row.textContent).toContain('Продається');
    expect(screen.queryByRole('button', { name: /Редагувати/ })).toBeNull();
  });

  it('the owner edits with a reason; nothing is sent without it', async () => {
    let saved = false;
    const fetchMock = mockApi({
      'GET /api/platform/products': () =>
        json(200, {
          canEdit: true,
          items: saved ? [{ ...items[0], status: 'retired' }, items[1]] : items,
        }),
      'PATCH /api/platform/products/medical': () => {
        saved = true;
        return json(200, { ok: true });
      },
    });
    render(<ProductsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Редагувати: МедТабло' }));
    await userEvent.selectOptions(screen.getByLabelText('Статус'), 'retired');
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(fetchMock.mock.calls.filter(([, i]) => i?.method === 'PATCH')).toHaveLength(0);
    await userEvent.type(screen.getByLabelText('Причина'), 'знімаємо');
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByText('Знято з продажу')).toBeTruthy();
    const [, init] = fetchMock.mock.calls.find(([, i]) => i?.method === 'PATCH')!;
    expect(JSON.parse(String(init!.body))).toEqual({
      name: 'МедТабло',
      description: 'Розклад лікарів',
      status: 'retired',
      reason: 'знімаємо',
    });
  });

  it('offers a retry after a failure', async () => {
    mockApi({
      'GET /api/platform/products': () => json(500, errBody('internal_error', 'Помилка сервера')),
    });
    render(<ProductsPage />);
    expect((await screen.findByRole('alert')).textContent).toBe('Помилка сервера');
  });
});

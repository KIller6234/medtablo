// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json, mockApi } from '../../test/helpers.js';
import { ClientsPage } from './ClientsPage.js';
import { card, list, options } from './fixtures.js';

type Routes = Parameters<typeof mockApi>[0];
const item = (n: number) => ({
  id: `h${n}`,
  at: '2026-12-08T10:00:00.000Z',
  actor: 'owner@example.org',
  action: 'entitlement.extend',
  entityId: 'e1',
  reason: `причина ${n}`,
  before: null,
  after: { status: 'active' },
});
const base = (history: Routes = {}): Routes => ({
  'GET /api/platform/clients/options': () => json(200, options),
  'GET /api/platform/clients?': () => json(200, list),
  'GET /api/platform/clients/c1': () => json(200, card),
  'GET /api/platform/clients/c1/history?page=1': () =>
    json(200, { total: 3, page: 1, pageSize: 2, items: [item(1), item(2)] }),
  'GET /api/platform/clients/c1/history?page=2': () =>
    json(200, { total: 3, page: 2, pageSize: 2, items: [item(3)] }),
  ...history,
});

afterEach(() => vi.unstubAllGlobals());

describe('grant form: errors are tied to their controls', () => {
  beforeEach(() => {
    window.location.hash = '#/clients/c1/grant';
  });

  it('the radio of chosen branches points to its error', async () => {
    mockApi(base());
    render(<ClientsPage />);
    await userEvent.selectOptions(await screen.findByLabelText('Продукт'), 'medical');
    const radio = screen.getByLabelText('Вибрані філії');
    await userEvent.click(radio);
    await userEvent.click(screen.getByRole('button', { name: 'Видати доступ' }));
    const alert = await screen.findByText('Виберіть хоча б одну філію або «Усі філії»');
    expect(radio.getAttribute('aria-invalid')).toBe('true');
    const id = radio.getAttribute('aria-describedby');
    expect(id).toBeTruthy();
    expect(document.getElementById(id!)).toBe(alert);
  });

  it('the checkbox of confirmed limits points to its error', async () => {
    mockApi(base());
    render(<ClientsPage />);
    await userEvent.selectOptions(await screen.findByLabelText('Продукт'), 'medical');
    await userEvent.click(screen.getByLabelText('Без підписки (безстроково, для пілотів і своїх)'));
    await userEvent.type(screen.getByLabelText('Екрани'), '0');
    await userEvent.type(screen.getByLabelText('Причина'), 'договір');
    await userEvent.click(screen.getByRole('button', { name: 'Видати доступ' }));
    const box = screen.getByLabelText('Підтверджую ліміти, нижчі за наявну кількість');
    await waitFor(() => expect(box.getAttribute('aria-invalid')).toBe('true'));
    const target = document.getElementById(box.getAttribute('aria-describedby') ?? 'none');
    expect(target?.textContent).toContain('Підтвердьте ліміти');
  });
});

describe('history of the client card', () => {
  beforeEach(() => {
    window.location.hash = '#/clients/c1';
  });

  it('adds the older rows below the shown ones instead of replacing them', async () => {
    mockApi(base());
    render(<ClientsPage />);
    const history = await screen.findByRole('table', { name: 'Історія змін' });
    expect(within(history).getAllByRole('row')).toHaveLength(3);
    const more = screen.getByRole('button', { name: /Показати давніші/ });
    expect(screen.getByText('Показано 2 із 3')).toBeTruthy();
    await userEvent.click(more);
    await waitFor(() => expect(within(history).getAllByRole('row')).toHaveLength(4));
    expect(screen.getByText('Показано 3 із 3')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Показати давніші/ })).toBeNull();
    expect(within(history).getByText('причина 1')).toBeTruthy();
    expect(within(history).getByText('причина 3')).toBeTruthy();
  });

  it('a failed load of older rows keeps the shown ones and offers a retry', async () => {
    mockApi(
      base({
        'GET /api/platform/clients/c1/history?page=2': () =>
          json(500, { error: { code: 'internal', message: 'Збій історії' } }),
      }),
    );
    render(<ClientsPage />);
    await screen.findByRole('table', { name: 'Історія змін' });
    await userEvent.click(screen.getByRole('button', { name: /Показати давніші/ }));
    expect((await screen.findByText('Збій історії')).getAttribute('role')).toBe('alert');
    expect(screen.getByText('причина 2')).toBeTruthy();
  });
});

// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../../app/AuthProvider.js';
import { json, makeUser, mockApi } from '../../test/helpers.js';
import { ClientsPage } from './ClientsPage.js';
import { list, options } from './fixtures.js';

const many = { ...list, total: 120, pageSize: 50 };
const page2 = { ...many, page: 2 };
const routes = (): Parameters<typeof mockApi>[0] => ({
  'GET /api/platform/auth/me': () => json(200, { user: makeUser('owner') }),
  'GET /api/platform/clients/options': () => json(200, options),
  'GET /api/platform/clients?': () => json(200, many),
  'GET /api/platform/clients?page=2': () => json(200, page2),
});
const renderPage = () =>
  render(
    <AuthProvider>
      <ClientsPage />
    </AuthProvider>,
  );

beforeEach(() => {
  window.location.hash = '#/clients';
});
afterEach(() => vi.unstubAllGlobals());

describe('client list: accessibility of the selection and the pager', () => {
  it('announces only the number chosen; the hint is outside the live region', async () => {
    mockApi(routes());
    renderPage();
    await userEvent.click(await screen.findByRole('checkbox', { name: /Вибрати клієнта/ }));
    const status = screen.getByText(/^Вибрано: 1/);
    expect(status.getAttribute('role')).toBe('status');
    expect(status.textContent).not.toContain('Вибір скидається');
    const hint = screen.getByText('Вибір скидається при зміні фільтрів.');
    expect(hint.closest('[role="status"]')).toBeNull();
  });

  it('marks "continue" unavailable (not busy) until a client is chosen', async () => {
    mockApi(routes());
    renderPage();
    const button = await screen.findByRole('button', { name: /Продовжити вибраним/ });
    expect(button.getAttribute('data-unavailable')).toBe('true');
    await userEvent.click(screen.getByRole('checkbox', { name: /Вибрати клієнта/ }));
    expect(button.getAttribute('data-unavailable')).toBeNull();
  });

  it('keeps the pager buttons focusable: aria-disabled instead of disabled', async () => {
    mockApi(routes());
    renderPage();
    const prev = await screen.findByRole('button', { name: 'Попередня' });
    expect(prev.hasAttribute('disabled')).toBe(false);
    expect(prev.getAttribute('aria-disabled')).toBe('true');
    prev.focus();
    await userEvent.click(prev);
    expect(window.location.hash).not.toContain('page=0');
    expect(document.activeElement).toBe(prev);
  });

  it('keeps the list, the choice and the focus while the next page loads', async () => {
    mockApi(routes());
    renderPage();
    await userEvent.click(await screen.findByRole('checkbox', { name: /Вибрати клієнта/ }));
    const next = screen.getByRole('button', { name: 'Наступна' });
    next.focus();
    await userEvent.click(next);
    await waitFor(() => expect(screen.getByText(/2 \/ 3/)).toBeTruthy());
    expect(screen.getByText(/^Вибрано: 1/)).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Наступна' }));
  });

  it('copies the column titles into the cells so a narrow window can print them', async () => {
    mockApi(routes());
    renderPage();
    const row = (await screen.findByRole('link', { name: 'Поліклініка № 1' })).closest('tr')!;
    const labels = [...row.querySelectorAll('td[data-label]')].map((c) =>
      c.getAttribute('data-label'),
    );
    expect(labels).toEqual(expect.arrayContaining(['ЄДРПОУ', 'Область', 'Екрани', 'Доступи']));
  });

  it('names the table by a caption only, and the region by the same caption', async () => {
    mockApi(routes());
    renderPage();
    const table = await screen.findByRole('table', { name: 'Список клієнтів' });
    expect(table.hasAttribute('aria-label')).toBe(false);
    expect(within(table).getByText('Список клієнтів', { selector: 'caption' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Список клієнтів' })).toBeTruthy();
  });

  it('gives the full name of a long client in the title of the link', async () => {
    mockApi(routes());
    renderPage();
    const link = await screen.findByRole('link', { name: 'Поліклініка № 1' });
    expect(link.getAttribute('title')).toBe('Поліклініка № 1');
  });
});

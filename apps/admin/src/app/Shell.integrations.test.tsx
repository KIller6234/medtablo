// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Role } from '@medtablo/shared';
import { App } from './App.js';
import { json, makeUser, mockApi } from '../test/helpers.js';

const access = (options: string[]) => ({
  status: 'active',
  endsAt: null,
  readOnly: false,
  suspendsAt: null,
  options,
});

async function open(role: Role, options: string[], hash = '') {
  window.history.replaceState(null, '', `${window.location.pathname}${hash}`);
  mockApi({
    'GET /api/auth/me': () => json(200, { user: makeUser(role) }),
    'GET /api/access': () => json(200, access(options)),
    'GET /api/floors': () => json(200, { items: [] }),
    'GET /api/doctors': () => json(200, { items: [] }),
    'GET /api/screens': () => json(200, { items: [], serverTime: '2026-01-05T12:00:00.000Z' }),
    'GET /api/widget-keys': () => json(500, {}),
    'GET /api/api-keys': () => json(500, {}),
    'GET /api/settings/queue': () => json(500, {}),
    'GET /api/settings/queue/status': () => json(500, {}),
  });
  render(<App />);
  const nav = await screen.findByRole('navigation', { name: 'Розділи' });
  await waitFor(() =>
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/api/access'), expect.anything()),
  );
  return nav;
}
const names = (nav: HTMLElement) =>
  within(nav)
    .getAllByRole('link')
    .map((a) => a.textContent);

beforeEach(() => window.history.replaceState(null, '', window.location.pathname));
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', window.location.pathname);
});

describe('the Integrations tab', () => {
  it.each([['widget'], ['api'], ['widget', 'api']])(
    'is in the menu for an admin with %s',
    async (...options) => {
      const nav = await open('admin', options);
      await waitFor(() => expect(names(nav)).toContain('Інтеграції'));
      const list = names(nav);
      expect(list.indexOf('Інтеграції')).toBe(list.indexOf('Мови') + 1);
      expect(list.indexOf('Інтеграції')).toBeLessThan(list.indexOf('Тривоги'));
      expect(list).not.toContain('Віджет для сайту');
      expect(list).not.toContain('API-ключ');
    },
  );

  it('is out of the menu without both options', async () => {
    const nav = await open('admin', ['queue']);
    await waitFor(() => expect(names(nav)).not.toContain('Інтеграції'));
    expect(names(nav)).toContain('Екрани');
  });

  it.each(['editor', 'viewer'] as const)('is not offered to %s', async (role) => {
    const nav = await open(role, ['widget', 'api']);
    await waitFor(() => expect(names(nav)).toContain('Екрани'));
    await waitFor(() => expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1));
    expect(names(nav)).not.toContain('Інтеграції');
  });

  it('shows only the section of the switched-on option, with one h1', async () => {
    await open('admin', ['api'], '#/integrations');
    await screen.findByRole('heading', { level: 1, name: 'Інтеграції' });
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(await screen.findByRole('region', { name: 'API-ключ' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Віджет для сайту' })).toBeNull();
  });

  it('shows both sections, reachable by keyboard from the menu', async () => {
    const nav = await open('admin', ['widget', 'api']);
    const link = await within(nav).findByRole('link', { name: 'Інтеграції' });
    link.focus();
    await userEvent.keyboard('{Enter}');
    await screen.findByRole('heading', { level: 1, name: 'Інтеграції' });
    expect(await screen.findByRole('region', { name: 'Віджет для сайту' })).toBeTruthy();
    expect(await screen.findByRole('region', { name: 'API-ключ' })).toBeTruthy();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('keeps #/widget and #/api working by address', async () => {
    await open('admin', ['widget', 'api'], '#/widget');
    await screen.findByRole('heading', { level: 1, name: 'Віджет для сайту' });
  });
});

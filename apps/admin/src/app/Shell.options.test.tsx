// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import { isOptionOff, TABS } from './tabs.js';
import { json, makeUser, mockApi } from '../test/helpers.js';

const access = (options: string[]) => ({
  status: 'active',
  endsAt: null,
  readOnly: false,
  suspendsAt: null,
  options,
});

async function open(accessBody: () => Response, hash = '') {
  window.history.replaceState(null, '', `${window.location.pathname}${hash}`);
  mockApi({
    'GET /api/auth/me': () => json(200, { user: makeUser('admin') }),
    'GET /api/access': accessBody,
    'GET /api/floors': () => json(200, { items: [] }),
    'GET /api/doctors': () => json(200, { items: [] }),
    'GET /api/users': () => json(200, { items: [] }),
    'GET /api/settings/queue': () => json(500, {}),
    'GET /api/settings/queue/status': () => json(500, {}),
  });
  render(<App />);
  return screen.findByRole('navigation', { name: 'Розділи' });
}
const links = (nav: HTMLElement) =>
  within(nav)
    .getAllByRole('link')
    .map((a) => a.textContent);

beforeEach(() => window.history.replaceState(null, '', window.location.pathname));
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', window.location.pathname);
});

describe('the queue option in the menu', () => {
  it('hides the Queue tab when the option is off', async () => {
    const nav = await open(() => json(200, access(['widget'])));
    await waitFor(() => expect(links(nav)).not.toContain('Черга'));
    expect(links(nav)).toContain('Екрани');
  });

  it('shows it when the option is on', async () => {
    const nav = await open(() => json(200, access(['queue'])));
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/api/access'), expect.anything()),
    );
    expect(links(nav)).toContain('Черга');
  });

  it('keeps it while the access is unknown (the server enforces the option)', async () => {
    const nav = await open(() => json(500, {}));
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(links(nav)).toContain('Черга');
  });

  it('opening the address of the hidden tab shows a notice, not the tab', async () => {
    await open(() => json(200, access([])), '#/queue');
    expect(await screen.findByRole('heading', { level: 2, name: 'Опцію вимкнено' })).toBeTruthy();
    expect(screen.getByText(/недоступний у вашому тарифі/)).toBeTruthy();
    expect(fetch).not.toHaveBeenCalledWith(
      expect.stringContaining('/api/settings/queue'),
      expect.anything(),
    );
  });
});

describe('isOptionOff', () => {
  const queue = TABS.find((t) => t.id === 'queue')!;
  const floors = TABS.find((t) => t.id === 'floors')!;
  it('depends on the option only', () => {
    expect(isOptionOff(queue, [])).toBe(true);
    expect(isOptionOff(queue, ['queue'])).toBe(false);
    expect(isOptionOff(queue, null)).toBe(false);
    expect(isOptionOff(floors, [])).toBe(false);
  });
});

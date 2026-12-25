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

describe('tabs of the product of the clinic', () => {
  const full = (extra: Record<string, unknown>) => ({ ...access(['queue']), ...extra });

  it('hides the clinic tabs and opens the product tab for a clinic of the product culture only', async () => {
    mockApi({
      'GET /api/auth/me': () => json(200, { user: makeUser('admin') }),
      'GET /api/access': () => json(200, full({ medical: false, culture: true })),
      'GET /api/users': () => json(200, { items: [] }),
    });
    render(<App />);
    const nav = await screen.findByRole('navigation', { name: 'Розділи' });
    await waitFor(() => expect(links(nav)).toContain('Культура'));
    expect(links(nav)).not.toContain('Розклад');
    expect(links(nav)).not.toContain('Поверхи');
    expect(links(nav)).not.toContain('Черга');
    expect(links(nav)).toContain('Мови');
    expect(links(nav)[0]).toBe('Культура');
    expect(within(nav).getByRole('link', { current: 'page' }).textContent).toBe('Культура');
  });

  it('keeps the clinic tabs when the access has no records (medical not false)', async () => {
    const nav = await open(() => json(200, access(['queue'])));
    await waitFor(() => expect(links(nav)).toContain('Розклад'));
    expect(links(nav)).toContain('Поверхи');
  });

  it('mounts no clinic tab while the access is pending, then opens the product tab', async () => {
    let release: (r: Response) => void = () => undefined;
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const fetchMock = mockApi({
      'GET /api/auth/me': () => json(200, { user: makeUser('admin') }),
      'GET /api/access': () => pending,
      'GET /api/floors': () => json(200, { items: [] }),
      'GET /api/doctors': () => json(200, { items: [] }),
    });
    // Load the lazy chunk beforehand, so a mounted ScheduleTab would ask for the doctors at once.
    await import('../features/schedule/ScheduleTab.js');
    render(<App />);
    await screen.findByRole('navigation', { name: 'Розділи' });
    await screen.findByText('Завантаження розділу…');
    await new Promise((r) => setTimeout(r, 100));
    const asked = () => fetchMock.mock.calls.map((c) => String(c[0]));
    expect(asked().some((u) => u.includes('/api/doctors') || u.includes('/api/floors'))).toBe(
      false,
    );
    release(json(200, full({ medical: false, culture: true })));
    await screen.findByRole('heading', { level: 1, name: 'Культура' });
    expect(asked().some((u) => u.includes('/api/doctors'))).toBe(false);
  });

  it('fails open when the access request fails: the clinic tabs open', async () => {
    const nav = await open(() => json(500, {}));
    await screen.findByRole('heading', { level: 1, name: 'Розклад' });
    expect(links(nav)).toContain('Розклад');
    // The tab is really mounted (it asks for its data), not stuck behind the pending placeholder.
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/doctors'),
        expect.anything(),
      ),
    );
    expect(screen.queryByText('Завантаження розділу…')).toBeNull();
  });

  it('keeps menu-less tabs reachable by the address only', async () => {
    const nav = await open(() => json(200, access(['widget', 'api', 'queue'])), '#/widget');
    await waitFor(() => expect(links(nav)).toContain('Екрани'));
    for (const name of ['Віджет для сайту', 'API-ключ', 'Листи', 'Сповіщення', 'Допомога'])
      expect(links(nav)).not.toContain(name);
    expect(
      TABS.filter((t) => t.menu === false)
        .map((t) => t.id)
        .sort(),
    ).toEqual(['api', 'help', 'mailTemplates', 'offlineNotify', 'widget']);
  });
});

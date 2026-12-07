// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Role } from '@medtablo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../../app/AuthProvider.js';
import { useRoute } from '../../app/router.js';
import { json, makeUser } from '../../test/helpers.js';
import LanguagesTab from './LanguagesTab.js';
import { installApi, item } from './testApi.js';

beforeEach(() => {
  window.location.hash = '#/languages';
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.location.hash = '';
});

function Page() {
  useRoute(['languages']);
  return <LanguagesTab />;
}

function setup(role: Role) {
  const api = installApi({
    list: [item('uk', 'Українська'), item('en', 'English'), item('de', 'Deutsch')],
  });
  const inner = globalThis.fetch;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) =>
      url === '/api/auth/me' ? json(200, { user: makeUser(role) }) : inner(url, init),
    ),
  );
  render(
    <AuthProvider>
      <Page />
    </AuthProvider>,
  );
  return api;
}

describe('LanguagesTab', () => {
  it('shows one list of languages with the interval and one save', async () => {
    setup('admin');
    expect(await screen.findByRole('group', { name: 'Які мови показувати' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Зберегти мови' })).toHaveLength(1);
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Мови табло',
    ]);
  });

  it('opens the editor of the language in the hash and goes back to the list', async () => {
    setup('admin');
    const user = userEvent.setup();
    await screen.findByRole('group', { name: 'Які мови показувати' });
    await user.click(screen.getByRole('link', { name: 'Редагувати переклади: Deutsch' }));
    await waitFor(() => expect(window.location.hash).toBe('#/languages/de'));
    expect(await screen.findByRole('heading', { name: 'Переклади: Deutsch (de)' })).toBeTruthy();
    await user.click(screen.getByRole('link', { name: '← Усі мови' }));
    expect(await screen.findByRole('group', { name: 'Які мови показувати' })).toBeTruthy();
  });

  it('a viewer gets the list read-only with the interval as text', async () => {
    setup('viewer');
    await screen.findByText(/Переглядати переклади можна/);
    expect(screen.queryByRole('button', { name: 'Додати мову' })).toBeNull();
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
  });

  it('follows the browser back button from the editor to the list', async () => {
    setup('editor');
    await screen.findByText(/Переглядати переклади можна/);
    act(() => {
      window.location.hash = '#/languages/de';
    });
    expect(await screen.findByRole('tablist')).toBeTruthy();
    act(() => {
      window.location.hash = '#/languages';
    });
    expect(await screen.findByText(/Переглядати переклади можна/)).toBeTruthy();
  });
});

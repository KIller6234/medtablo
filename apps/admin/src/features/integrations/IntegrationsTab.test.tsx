// @vitest-environment jsdom
// "Інтеграції": the sections follow the options (fail-open while unknown) and the heading levels nest.
import { render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.js';
import { json, makeUser, mockApi } from '../../test/helpers.js';

const widgetSettings = {
  origin: 'https://display.example.com',
  keys: [
    {
      id: 'k1',
      publicKey: `wk_${'k'.repeat(22)}`,
      label: 'Сайт',
      branchId: null,
      allowedOrigins: ['https://clinic.com.ua'],
      createdAt: '2026-12-19T10:00:00.000Z',
      lastSeenAt: null,
    },
  ],
  branches: [],
  floors: [],
  languages: [{ code: 'uk', name: 'Українська' }],
};
const apiSettings = {
  origin: 'https://display.example.com',
  keys: [
    {
      id: 'a1',
      prefix: 'mtk_KKKK',
      label: 'ERP',
      createdAt: '2026-12-20T10:00:00.000Z',
      lastUsedAt: null,
    },
  ],
};
const access = (options: string[]) => ({
  status: 'active',
  endsAt: null,
  readOnly: false,
  suspendsAt: null,
  options,
});

function open(accessBody: () => Response) {
  window.history.replaceState(null, '', `${window.location.pathname}#/integrations`);
  mockApi({
    'GET /api/auth/me': () => json(200, { user: makeUser('admin') }),
    'GET /api/access': accessBody,
    'GET /api/widget-keys': () => json(200, widgetSettings),
    'GET /api/api-keys': () => json(200, apiSettings),
  });
  render(<App />);
}

beforeEach(() => window.history.replaceState(null, '', window.location.pathname));
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', window.location.pathname);
});

describe('IntegrationsTab', () => {
  it('shows both sections when the access request fails (fail-open)', async () => {
    open(() => json(500, {}));
    expect(await screen.findByRole('region', { name: 'Віджет для сайту' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'API-ключ' })).toBeTruthy();
  });

  it('shows only the widget when only the option widget is on', async () => {
    open(() => json(200, access(['widget'])));
    expect(await screen.findByRole('region', { name: 'Віджет для сайту' })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('region', { name: 'API-ключ' })).toBeNull());
  });

  it('shows only the API key when only the option api is on', async () => {
    open(() => json(200, access(['api'])));
    expect(await screen.findByRole('region', { name: 'API-ключ' })).toBeTruthy();
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Віджет для сайту' })).toBeNull(),
    );
  });

  it('nests the headings: page h1, section h2, subsections h3, key cards h4', async () => {
    open(() => json(200, access(['widget', 'api'])));
    const widget = await screen.findByRole('region', { name: 'Віджет для сайту' });
    const api = screen.getByRole('region', { name: 'API-ключ' });
    await within(widget).findByRole('heading', { level: 3, name: 'Ключі' });
    await within(api).findByRole('heading', { level: 3, name: 'Активні ключі' });
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(within(widget).queryAllByRole('heading', { level: 2 }).length).toBe(1);
    expect(within(api).queryAllByRole('heading', { level: 2 }).length).toBe(1);
    expect(within(widget).getByRole('heading', { level: 4, name: /Сайт/ })).toBeTruthy();
    expect(within(api).getByRole('heading', { level: 4, name: 'ERP' })).toBeTruthy();
  });
});

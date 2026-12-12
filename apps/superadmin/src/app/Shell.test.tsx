// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json, makeUser, mockApi } from '../test/helpers.js';
import { App } from './App.js';

const routes = {
  'GET /api/platform/dashboard': () =>
    json(200, {
      generatedAt: '2026-12-09T10:00:00.000Z',
      today: '2026-12-09',
      failed: [],
      clients: {
        total: 0,
        withoutAccess: 0,
        byStatus: { trial: 0, active: 0, past_due: 0, suspended: 0, closed: 0 },
      },
      expiring: { within7: 0, within30: 0, items: [] },
      screens: { paired: 0, online: 0, offline: 0 },
      services: {
        db: 'ok',
        accessStatusJob: { enabled: true, stale: false, lastSuccessAt: null },
        alerts: { status: 'ok', problem: false, lastSuccessAt: null },
        problems: [],
      },
    }),
  'GET /api/platform/auth/me': () => json(200, { user: makeUser('owner') }),
  'GET /api/platform/clients/options': () =>
    json(200, { today: '2026-12-08', regions: [], products: [], plans: [] }),
  'GET /api/platform/clients?': () => json(200, { total: 0, page: 1, pageSize: 50, items: [] }),
};

async function setup() {
  mockApi(routes);
  render(<App />);
  const menu = await screen.findByRole('button', { name: 'Меню' });
  const nav = screen.getByRole('navigation', { name: 'Розділи' });
  const column = menu.closest('header')!.parentElement!;
  return { menu, nav, column };
}

beforeEach(() => {
  window.location.hash = '';
});
afterEach(() => vi.unstubAllGlobals());

describe('mobile menu', () => {
  it('keeps one label and exposes expanded state and the controlled drawer', async () => {
    const { menu } = await setup();
    expect(menu.getAttribute('aria-expanded')).toBe('false');
    const drawer = document.getElementById(menu.getAttribute('aria-controls') ?? '');
    expect(drawer?.contains(screen.getByRole('navigation', { name: 'Розділи' }))).toBe(true);
    await userEvent.click(menu);
    expect(menu.getAttribute('aria-expanded')).toBe('true');
    expect(menu.getAttribute('aria-label')).toBe('Меню');
  });

  it('moves focus to the first link and makes the rest of the page inert', async () => {
    const { menu, nav, column } = await setup();
    await userEvent.click(menu);
    await waitFor(() => expect(document.activeElement).toBe(nav.querySelector('a')));
    expect(column.hasAttribute('inert')).toBe(true);
  });

  it('closes on Escape, gives the focus back to the menu button and lifts the inert', async () => {
    const { menu, column } = await setup();
    await userEvent.click(menu);
    await userEvent.keyboard('{Escape}');
    expect(menu.getAttribute('aria-expanded')).toBe('false');
    expect(column.hasAttribute('inert')).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(menu));
  });

  it('closes on a click on the current section and puts the focus on the heading', async () => {
    const { menu, nav } = await setup();
    await userEvent.click(menu);
    const current = nav.querySelector<HTMLElement>('[aria-current="page"]')!;
    await userEvent.click(current);
    expect(menu.getAttribute('aria-expanded')).toBe('false');
    const h1 = screen.getByRole('heading', { level: 1 });
    await waitFor(() => expect(document.activeElement).toBe(h1));
  });

  it('closes on a click on the backdrop and returns to the menu button', async () => {
    const { menu } = await setup();
    await userEvent.click(menu);
    const backdrop = document.querySelector<HTMLElement>(
      '[aria-hidden="true"][class*="backdrop"]',
    )!;
    await userEvent.click(backdrop);
    await waitFor(() => expect(document.activeElement).toBe(menu));
  });
});

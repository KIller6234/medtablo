// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errBody, json } from '../../test/helpers.js';
import { NightReloadPanel } from './NightReloadPanel.js';

let on: boolean;
let puts: unknown[];
let failPut: boolean;
const view = () => ({ langs: ['uk'], seconds: 15, nightReload: on, available: [] });

beforeEach(() => {
  on = true;
  puts = [];
  failPut = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (url !== '/api/settings/lang-rotation') throw new Error(`Unmocked ${method} ${url}`);
      if (method === 'GET') return json(200, view());
      puts.push(JSON.parse(init!.body as string));
      if (failPut) return json(500, errBody('internal', 'boom'));
      on = (puts.at(-1) as { nightReload: boolean }).nightReload;
      return json(200, view());
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('NightReloadPanel', () => {
  it('is on by default and sends only the switch when changed', async () => {
    const user = userEvent.setup();
    render(<NightReloadPanel canEdit />);
    const box = (await screen.findByRole('checkbox', {
      name: /Нічне оновлення табло/,
    })) as HTMLInputElement;
    expect(box.checked).toBe(true);
    await user.click(box);
    await waitFor(() => expect(puts).toEqual([{ nightReload: false }]));
    expect(await screen.findByText(/вимкнено/)).toBeTruthy();
    expect(box.checked).toBe(false);
  });
  it('a failed save puts the box back and says so', async () => {
    const user = userEvent.setup();
    failPut = true;
    render(<NightReloadPanel canEdit />);
    const box = (await screen.findByRole('checkbox')) as HTMLInputElement;
    await user.click(box);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(box.checked).toBe(true);
  });
  it('without the right to edit the box is disabled and explained', async () => {
    render(<NightReloadPanel canEdit={false} />);
    const box = (await screen.findByRole('checkbox')) as HTMLInputElement;
    expect(box.disabled).toBe(true);
    expect(screen.getByText(/лише адміністратор/)).toBeTruthy();
  });
});

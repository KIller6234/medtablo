// @vitest-environment jsdom
// P6.7: the "API key" tab: the key is shown once, rotation and revoke ask first.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ApiKeySettings, ApiKeyView } from '@medtablo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json } from '../../test/helpers.js';
import ApiKeysTab from './ApiKeysTab.js';

const KEY = `mtk_${'K'.repeat(43)}`;
const item = (over: Partial<ApiKeyView> = {}): ApiKeyView => ({
  id: 'k1',
  prefix: 'mtk_KKKK',
  label: 'ERP',
  createdAt: '2026-12-20T10:00:00.000Z',
  lastUsedAt: null,
  ...over,
});
let settings: ApiKeySettings;
let calls: { method: string; url: string; body: unknown }[];

beforeEach(() => {
  settings = { origin: 'https://display.example.com', keys: [] };
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (method === 'GET') return json(200, settings);
      calls.push({ method, url, body: init?.body ? JSON.parse(init.body as string) : undefined });
      if (method === 'DELETE') {
        settings = { ...settings, keys: [] };
        return new Response(null, { status: 204 });
      }
      settings = { ...settings, keys: [item()] };
      return json(201, { ...item(), key: KEY });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('ApiKeysTab', () => {
  it('creates a key, shows it once with the curl example, then hides it', async () => {
    const user = userEvent.setup();
    render(<ApiKeysTab />);
    await user.type(await screen.findByLabelText('Назва ключа (для себе)'), 'ERP');
    await user.click(screen.getByRole('button', { name: 'Створити ключ' }));
    const field = await screen.findByLabelText(/Ключ \(показується один раз\)/);
    expect((field as HTMLInputElement).value).toBe(KEY);
    expect((screen.getByLabelText('Приклад запиту') as HTMLTextAreaElement).value).toContain(
      `Bearer ${KEY}`,
    );
    expect(calls[0]).toMatchObject({ method: 'POST', body: { label: 'ERP' } });
    // The focus goes to the block with the new key, so a screen reader reads the warning first.
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Ваш новий ключ' }));
    await user.click(screen.getByRole('button', { name: 'Закрити' }));
    expect(screen.queryByDisplayValue(KEY)).toBeNull();
    expect(screen.queryByRole('region', { name: 'Ваш новий ключ' })).toBeNull();
    // The list never has the whole key, only the prefix.
    expect(screen.getByText('mtk_KKKK…')).toBeTruthy();
    expect(document.body.textContent).not.toContain(KEY);
  });

  it('asks before a revoke', async () => {
    settings = { ...settings, keys: [item()] };
    const user = userEvent.setup();
    render(<ApiKeysTab />);
    await user.click(await screen.findByRole('button', { name: 'Відкликати' }));
    expect(calls).toHaveLength(0);
    await user.click(screen.getAllByRole('button', { name: 'Відкликати' }).at(-1)!);
    await waitFor(() => expect(calls[0]).toMatchObject({ method: 'DELETE' }));
    expect(await screen.findByText('Ключів ще немає.')).toBeTruthy();
  });

  it('a rotated key is shown once as well', async () => {
    settings = { ...settings, keys: [item()] };
    const user = userEvent.setup();
    render(<ApiKeysTab />);
    await user.click(await screen.findByRole('button', { name: 'Замінити ключ' }));
    await user.click(screen.getAllByRole('button', { name: 'Замінити ключ' }).at(-1)!);
    expect(((await screen.findByLabelText(/показується один раз/)) as HTMLInputElement).value).toBe(
      KEY,
    );
    expect(calls[0]!.url).toContain('/regenerate');
  });
});

describe('ApiKeysTab limit', () => {
  it('names the limit from the shared constant', async () => {
    settings = { ...settings, keys: [item({ id: 'a' }), item({ id: 'b' }), item({ id: 'c' })] };
    render(<ApiKeysTab />);
    expect(await screen.findByText(/Досягнуто 3 активних ключів/)).toBeTruthy();
  });
});

// @vitest-environment jsdom
// Д5: the "widget for the website" tab: consent before a key, sites, generator, revoke.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { WidgetKeyView, WidgetSettings } from '@medtablo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errBody, json } from '../../test/helpers.js';
import WidgetTab from './WidgetTab.js';

const KEY = `wk_${'k'.repeat(22)}`;
const key = (over: Partial<WidgetKeyView> = {}): WidgetKeyView => ({
  id: 'k1',
  publicKey: KEY,
  label: 'Сайт клініки',
  branchId: null,
  allowedOrigins: ['https://clinic.com.ua'],
  createdAt: '2026-12-19T10:00:00.000Z',
  lastSeenAt: null,
  ...over,
});
let settings: WidgetSettings;
let calls: { method: string; url: string; body: unknown }[];
let failWrite: (() => Response) | null;

beforeEach(() => {
  settings = {
    origin: 'https://display.example.com',
    keys: [],
    branches: [],
    floors: [{ number: 2, name: 'Дитяче', branchId: null }],
    languages: [
      { code: 'uk', name: 'Українська' },
      { code: 'en', name: 'English' },
    ],
  };
  calls = [];
  failWrite = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? (JSON.parse(init.body as string) as unknown) : undefined;
      if (method === 'GET') return json(200, settings);
      calls.push({ method, url, body });
      if (failWrite) return failWrite();
      if (method === 'DELETE') {
        settings = { ...settings, keys: [] };
        return new Response(null, { status: 204 });
      }
      settings = { ...settings, keys: [key()] };
      return json(method === 'POST' ? 201 : 200, key());
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const snippet = (name: RegExp) => screen.getByRole<HTMLTextAreaElement>('textbox', { name }).value;

describe('WidgetTab', () => {
  it('does not create a key without the consent, then sends the sites one per line', async () => {
    const user = userEvent.setup();
    render(<WidgetTab />);
    await user.type(await screen.findByLabelText(/Адреси ваших сайтів/), 'clinic.com.ua\n\n a.ua ');
    const submit = screen.getByRole('button', { name: 'Створити ключ' });
    await user.click(submit);
    expect(calls).toEqual([]);
    expect(screen.getByRole('alert').textContent).toContain('згоду лікарів');
    await user.click(screen.getByRole('checkbox', { name: /отримав згоду лікарів/ }));
    await user.click(submit);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({
      method: 'POST',
      url: '/api/widget-keys',
      body: {
        label: '',
        branchId: null,
        allowedOrigins: ['clinic.com.ua', 'a.ua'],
        consent: true,
      },
    });
  });

  it('writes both snippets for the chosen floor, language and theme', async () => {
    settings.keys = [key()];
    const user = userEvent.setup();
    render(<WidgetTab />);
    await screen.findByRole('textbox', { name: /Код зі скриптом/ });
    expect(snippet(/Код зі скриптом/)).toContain(`data-key="${KEY}" data-zone="all"`);
    await user.selectOptions(screen.getByLabelText('Поверх'), '2');
    await user.selectOptions(screen.getByLabelText('Мова'), 'en');
    await user.selectOptions(screen.getByLabelText('Тема'), 'contrast');
    expect(snippet(/Код зі скриптом/)).toContain(
      'data-zone="2" data-lang="en" data-theme="contrast"',
    );
    expect(snippet(/Простий iframe/)).toContain(
      `https://display.example.com/widget/${KEY}?zone=2&amp;lang=en&amp;theme=contrast`,
    );
    const copy = vi.spyOn(navigator.clipboard, 'writeText');
    await user.click(screen.getByRole('button', { name: 'Копіювати код зі скриптом' }));
    expect(copy).toHaveBeenCalledWith(snippet(/Код зі скриптом/));
  });

  it('says when nobody may frame the widget and when the public address is not set', async () => {
    settings.keys = [key({ allowedOrigins: [] })];
    settings.origin = null;
    render(<WidgetTab />);
    expect(await screen.findByText(/Сайти не вказано/)).toBeTruthy();
    expect(screen.getByText(/PUBLIC_URL/)).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: /Код зі скриптом/ })).toBeNull();
  });

  it('revokes only after a confirmation and shows a server refusal', async () => {
    settings.keys = [key()];
    const user = userEvent.setup();
    render(<WidgetTab />);
    await user.click(await screen.findByRole('button', { name: 'Відкликати' }));
    expect(calls).toEqual([]);
    const dialog = screen.getByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Відкликати' }));
    await waitFor(() => expect(calls[0]?.method).toBe('DELETE'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    failWrite = () => json(400, errBody('invalid_origin', 'Не вдалося прийняти адресу сайту: x'));
    await user.click(screen.getByRole('checkbox', { name: /отримав згоду лікарів/ }));
    await user.click(screen.getByRole('button', { name: 'Створити ключ' }));
    expect((await screen.findByRole('alert')).textContent).toContain('адресу сайту');
  });

  it('lets a key of a branch outside the access be moved to all branches', async () => {
    settings.branches = [{ id: 'b2', name: 'Друга' }];
    settings.keys = [key({ branchId: 'gone' })];
    const user = userEvent.setup();
    render(<WidgetTab />);
    const card = await screen.findByRole('form', { name: /Сайт клініки/ });
    const select = within(card).getByLabelText<HTMLSelectElement>('Філія');
    expect(select.value).toBe('gone');
    expect(within(select).getByRole('option', { name: 'філія поза доступом' })).toBeTruthy();
    await user.selectOptions(select, 'Усі філії');
    await user.click(within(card).getByRole('button', { name: 'Зберегти' }));
    await waitFor(() => expect(calls[0]?.body).toMatchObject({ branchId: null }));
  });

  it('reports next to the form that was saved and keeps the focus there', async () => {
    settings.keys = [key()];
    const user = userEvent.setup();
    render(<WidgetTab />);
    const card = await screen.findByRole('form', { name: /Сайт клініки/ });
    await user.clear(within(card).getByLabelText(/Назва ключа/));
    await user.type(within(card).getByLabelText(/Назва ключа/), 'x');
    const save = within(card).getByRole('button', { name: 'Зберегти' });
    await user.click(save);
    await waitFor(() => expect(within(card).getByText(/Збережено/)).toBeTruthy());
    expect(document.activeElement).toBe(save);
    // The fields show what the server stored.
    expect(within(card).getByLabelText<HTMLInputElement>(/Назва ключа/).value).toBe('Сайт клініки');

    failWrite = () => json(400, errBody('invalid_origin', 'Погана адреса'));
    await user.click(save);
    expect((await within(card).findByRole('alert')).textContent).toBe('Погана адреса');
  });

  it('moves the focus to the result of a revoke', async () => {
    settings.keys = [key()];
    const user = userEvent.setup();
    render(<WidgetTab />);
    await user.click(await screen.findByRole('button', { name: 'Відкликати' }));
    const dialog = screen.getByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Відкликати' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement?.textContent).toContain('Збережено');
  });

  it('returns the focus to the opener when a later dialog is cancelled', async () => {
    settings.keys = [key()];
    const user = userEvent.setup();
    render(<WidgetTab />);
    // A replacement first: it leaves an outcome message and the card stays.
    await user.click(await screen.findByRole('button', { name: 'Замінити ключ' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Замінити ключ' }),
    );
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    const opener = screen.getByRole('button', { name: 'Відкликати' });
    await user.click(opener);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(document.activeElement).toBe(opener);
  });

  it('offers only the floors of the branch of the chosen key', async () => {
    settings.branches = [
      { id: 'b1', name: 'Перша' },
      { id: 'b2', name: 'Друга' },
    ];
    settings.floors = [
      { number: 1, name: '', branchId: 'b1' },
      { number: 2, name: '', branchId: 'b2' },
    ];
    settings.keys = [key(), key({ id: 'k2', label: 'Філійний', branchId: 'b2' })];
    const user = userEvent.setup();
    render(<WidgetTab />);
    const zone = await screen.findByLabelText<HTMLSelectElement>('Поверх');
    const floors = () => [...zone.options].map((o) => o.value);
    expect(floors()).toEqual(['all', '1', '2']);
    await user.selectOptions(zone, '1');
    await user.selectOptions(screen.getByLabelText('Ключ'), 'k2');
    expect(floors()).toEqual(['all', '2']);
    expect(snippet(/Код зі скриптом/)).toContain('data-zone="all"');
  });
});

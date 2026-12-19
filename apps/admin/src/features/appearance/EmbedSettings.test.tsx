// @vitest-environment jsdom
// ADR 0029: the cabinet form of the block with a foreign page.
import type { EmbedSettings as Embed } from '@medtablo/shared';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errBody, json } from '../../test/helpers.js';
import { EmbedSettings } from './EmbedSettings.js';

const EMPTY: Embed = { enabled: false, url: '', placement: 'right', sizePct: 30, allow: [] };
const SAVED: Embed = {
  enabled: true,
  url: 'https://news.example.com/a',
  placement: 'bottom',
  sizePct: 25,
  allow: ['news.example.com', '*.clinic.org.ua'],
};
let stored: Embed;
let puts: unknown[];
let posts: number;
let failPut: (() => Response) | null;
let probeAnswer: Embed;

beforeEach(() => {
  stored = { ...EMPTY };
  puts = [];
  posts = 0;
  failPut = null;
  probeAnswer = { ...SAVED, probe: { state: 'ok', at: '2026-12-18T10:00:00.000Z' } };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (url === '/api/settings/embed' && method === 'GET') return json(200, stored);
      if (url === '/api/settings/embed' && method === 'PUT') {
        puts.push(JSON.parse(init!.body as string));
        if (failPut) return failPut();
        stored = { ...(JSON.parse(init!.body as string) as Embed) };
        return json(200, stored);
      }
      if (url === '/api/settings/embed/probe' && method === 'POST') {
        posts++;
        stored = probeAnswer;
        return json(200, stored);
      }
      throw new Error(`Unmocked ${method} ${url}`);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const OWN = ['display.itbells.app'];
const open = async (canEdit = true) => {
  render(<EmbedSettings canEdit={canEdit} own={OWN} />);
  await screen.findByLabelText('Адреса сторінки (https://…)');
};
const url = () => screen.getByLabelText('Адреса сторінки (https://…)') as HTMLInputElement;
const allow = () =>
  screen.getByLabelText('Дозволені домени (по одному в рядку)') as HTMLTextAreaElement;
const saveBtn = () => screen.getByRole('button', { name: 'Зберегти' });

describe('reading', () => {
  it('shows the saved block, the public-address warning and a fieldset that names its purpose', async () => {
    stored = { ...SAVED, probe: { state: 'ok', at: '2026-12-18T10:00:00.000Z' } };
    await open();
    expect(screen.getByRole('heading', { name: 'Сторінка сайту на табло' })).toBeTruthy();
    expect(url().value).toBe('https://news.example.com/a');
    expect(allow().value).toBe('news.example.com\n*.clinic.org.ua');
    expect(
      (screen.getByLabelText('Показувати сторінку на табло') as HTMLInputElement).checked,
    ).toBe(true);
    expect((screen.getByLabelText('Де показувати') as HTMLSelectElement).value).toBe('bottom');
    expect((screen.getByLabelText('Розмір, % площі') as HTMLInputElement).value).toBe('25');
    expect(screen.getByText(/Адресу бачить кожен, хто має доступ до табло/)).toBeTruthy();
    expect(screen.getByText('Сайт дозволяє показ на табло.')).toBeTruthy();
  });

  it('shows a load error with a retry', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json(500, errBody('internal_error', 'x'))),
    );
    render(<EmbedSettings canEdit own={OWN} />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Спробувати ще раз' })).toBeTruthy();
  });
});

describe('roles', () => {
  it('a non-admin reads only: fields are disabled, no save and no check button, a note says so', async () => {
    stored = { ...SAVED };
    await open(false);
    expect(url().matches(':disabled')).toBe(true);
    expect(allow().matches(':disabled')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Зберегти' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Перевірити' })).toBeNull();
    expect(screen.getByText('Змінювати цей блок може лише адміністратор.')).toBeTruthy();
    expect(url().value).toBe('https://news.example.com/a');
  });
});

describe('editing and saving', () => {
  it('saves a normalized body and says so', async () => {
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByLabelText('Показувати сторінку на табло'));
    await user.type(url(), 'https://news.example.com/a');
    await user.type(allow(), 'News.Example.com{enter}*.Clinic.org.ua');
    await user.selectOptions(screen.getByLabelText('Де показувати'), 'bottom');
    await user.clear(screen.getByLabelText('Розмір, % площі'));
    await user.type(screen.getByLabelText('Розмір, % площі'), '25');
    await user.click(saveBtn());
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toEqual({
      enabled: true,
      url: 'https://news.example.com/a',
      placement: 'bottom',
      sizePct: 25,
      allow: ['news.example.com', '*.clinic.org.ua'],
    });
    expect(await screen.findByText(/Збережено\. Табло оновиться/)).toBeTruthy();
  });

  it('a size outside the range of the place is named in words and tied to the field', async () => {
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByLabelText('Показувати сторінку на табло'));
    await user.type(url(), 'https://news.example.com/a');
    await user.type(allow(), 'news.example.com');
    const size = screen.getByLabelText('Розмір, % площі') as HTMLInputElement;
    await user.clear(size);
    await user.type(size, '45');
    await user.click(saveBtn());
    expect(await screen.findAllByText(/Розмір має бути від 20 до 30 %/)).not.toHaveLength(0);
    expect(puts).toHaveLength(0);
    expect(size.getAttribute('aria-invalid')).toBe('true');
    expect(size.getAttribute('aria-describedby')).toContain('sizeerr');
    expect(size.getAttribute('aria-describedby')).toContain('sizehint');
    // Moving to the bottom puts a size that fits the new range.
    await user.selectOptions(screen.getByLabelText('Де показувати'), 'bottom');
    expect(size.value).toBe('35');
    expect(screen.getByText(/Від 20 до 35 % висоти/)).toBeTruthy();
  });

  it('parse errors are announced after a pause; the list itself is not a live region', async () => {
    const user = userEvent.setup();
    await open();
    await user.type(allow(), 'bad entry!');
    const list = screen.getByRole('list', { name: 'Буде збережено як' });
    expect(list.getAttribute('aria-live')).toBeNull();
    await waitFor(
      () =>
        expect(document.querySelector('[data-allow-errors]')?.textContent).toContain('Рядок 1:'),
      { timeout: 3000 },
    );
    expect(document.querySelector('[data-allow-errors]')?.getAttribute('aria-live')).toBe('polite');
  });

  it('does not send a hostile address: the reason is named, nothing is sent', async () => {
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByLabelText('Показувати сторінку на табло'));
    await user.type(allow(), 'news.example.com');
    for (const [typed, message] of [
      ['http://news.example.com/', 'Дозволені лише адреси https://'],
      ['https://display.itbells.app/', 'Не можна показувати сторінки самого табло та його домену'],
      ['https://127.0.0.1/', 'IP-адреси не дозволені, потрібна назва сайту'],
      ['https://other.org/', 'Домен адреси не входить до списку дозволених'],
      ['https://news.example.com:8443/', 'Адреса не може містити порт'],
    ] as const) {
      await user.clear(url());
      await user.type(url(), typed);
      await user.click(saveBtn());
      expect((await screen.findByRole('alert')).textContent).toContain(message);
    }
    expect(puts).toEqual([]);
  });

  it('names the bad line of the allowlist and shows how every good line will be saved (both forms of an IDN)', async () => {
    const user = userEvent.setup();
    await open();
    await user.type(allow(), 'News.example.com{enter}*.com.ua{enter}пошта.укр{enter}itbells.app');
    const parsed = screen.getByRole('list', { name: 'Буде збережено як' });
    const items = within(parsed)
      .getAllByRole('listitem')
      .map((i) => i.textContent);
    expect(items[0]).toContain('news.example.com');
    expect(items[1]).toContain('Рядок 2');
    expect(items[1]).toContain('Не можна дозволити весь публічний домен');
    expect(items[2]).toContain('пошта.укр');
    expect(items[2]).toContain('xn--');
    expect(items[3]).toContain('Рядок 4');
    expect(items[3]).toContain('Не можна показувати сторінки самого табло');
  });

  it('shows the server refusal text', async () => {
    failPut = () =>
      json(400, errBody('invalid_embed', 'Домен адреси не входить до списку дозволених'));
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByLabelText('Показувати сторінку на табло'));
    await user.type(url(), 'https://news.example.com/');
    await user.type(allow(), 'news.example.com');
    await user.click(saveBtn());
    expect((await screen.findByRole('alert')).textContent).toContain('Не вдалося зберегти');
  });

  it('adds the host of the address to the list with one button', async () => {
    const user = userEvent.setup();
    await open();
    await user.type(url(), 'https://News.Example.com/page?x=1');
    await user.click(screen.getByRole('button', { name: 'Додати домен адреси до списку' }));
    expect(allow().value).toBe('news.example.com');
    expect(screen.queryByRole('button', { name: 'Додати домен адреси до списку' })).toBeNull();
  });

  it('nothing changed: the button says so and nothing is sent', async () => {
    stored = { ...SAVED };
    const user = userEvent.setup();
    await open();
    expect(screen.getByText('Змін немає')).toBeTruthy();
    await user.click(saveBtn());
    expect(puts).toEqual([]);
  });
});

describe('the check', () => {
  it('runs the server check of the SAVED address and shows the result with the reason and the date', async () => {
    stored = { ...SAVED };
    probeAnswer = {
      ...SAVED,
      probe: { state: 'blocked', at: '2026-12-18T10:00:00.000Z', reason: 'x-frame-options' },
    };
    const user = userEvent.setup();
    await open();
    expect(screen.getByText('Ще не перевірялося.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Перевірити' }));
    await waitFor(() => expect(posts).toBe(1));
    expect(await screen.findByText(/Сайт забороняє показ на табло/)).toBeTruthy();
    expect(screen.getByText(/заголовок X-Frame-Options/)).toBeTruthy();
  });

  it('is off while there are unsaved changes or no saved address', async () => {
    const user = userEvent.setup();
    await open();
    const btn = screen.getByRole('button', { name: 'Перевірити' }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(screen.getByText('Спершу збережіть адресу сторінки.')).toBeTruthy();
    cleanup();
    stored = { ...SAVED };
    await open();
    expect((screen.getByRole('button', { name: 'Перевірити' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    await user.type(url(), '/x');
    expect((screen.getByRole('button', { name: 'Перевірити' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.getByText('Спершу збережіть зміни.')).toBeTruthy();
  });
});

describe('a check that could not decide', () => {
  it.each(['unreachable', 'inconclusive'] as const)(
    '%s says "could not check" and that the page is shown, never "allows"',
    async (state) => {
      stored = { ...SAVED, probe: { state, at: '2026-12-18T10:00:00.000Z' } };
      await open();
      expect(screen.getByText(/Не вдалося перевірити сайт/)).toBeTruthy();
      expect(screen.queryByText('Сайт дозволяє показ на табло.')).toBeNull();
    },
  );
});

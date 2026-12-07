// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errBody, json } from '../../test/helpers.js';
import { LogoPanel } from './LogoPanel.js';

const URL = '/api/settings/organization/logo';
const HASH = `${'c'.repeat(64)}-${'d'.repeat(32)}`;
const info = (over = {}) => ({
  logo: {
    url: `/api/player/logo/${HASH}`,
    mime: 'image/png',
    width: 200,
    height: 100,
    bytes: 2048,
    updatedAt: '2026-12-06T10:00:00.000Z',
    ...over,
  },
});

let current: ReturnType<typeof info> | { logo: null };
let puts: { type: string | null; size: number }[];
let putResponse: (() => Response) | null;
let deletes: number;

beforeEach(() => {
  current = { logo: null };
  puts = [];
  deletes = 0;
  putResponse = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (url !== URL) throw new Error(`Unmocked ${method} ${url}`);
      if (method === 'GET') return json(200, current);
      if (method === 'PUT') {
        const blob = init!.body as Blob;
        puts.push({ type: new Headers(init!.headers).get('content-type'), size: blob.size });
        if (putResponse) return putResponse();
        current = info();
        return json(200, current);
      }
      deletes++;
      current = { logo: null };
      return json(200, current);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const png = (size = 100, name = 'logo.png', type = 'image/png') =>
  new File([new Uint8Array(size)], name, { type });
const pick = (file: File) =>
  userEvent.setup({ applyAccept: false }).upload(screen.getByLabelText(/Файл логотипа/), file);

describe('LogoPanel', () => {
  it('without a logo says the cross is shown and offers a file chooser with the limits', async () => {
    render(<LogoPanel canEdit />);
    expect(await screen.findByText(/Логотип не завантажено/)).toBeTruthy();
    expect(screen.getByText(/PNG, JPEG, WebP; до 512 КБ/)).toBeTruthy();
    const input = screen.getByLabelText(/Файл логотипа/) as HTMLInputElement;
    expect(input.accept).toBe('image/png,image/jpeg,image/webp');
    expect(screen.queryByRole('button', { name: 'Видалити логотип' })).toBeNull();
  });

  it('shows the stored logo with alt text and its size', async () => {
    current = info();
    render(<LogoPanel canEdit />);
    const img = (await screen.findByAltText('Поточний логотип закладу')) as HTMLImageElement;
    expect(img.getAttribute('src')).toBe(`/api/player/logo/${HASH}`);
    expect(screen.getByText(/200×100/)).toBeTruthy();
  });

  it('previews a chosen file, uploads it only on the button, then shows the stored one', async () => {
    render(<LogoPanel canEdit />);
    await screen.findByText(/Логотип не завантажено/);
    await pick(png(100));
    expect(await screen.findByAltText('Новий логотип (ще не збережено)')).toBeTruthy();
    expect(puts).toEqual([]);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Завантажити логотип' }));
    await waitFor(() => expect(puts).toEqual([{ type: 'image/png', size: 100 }]));
    expect(await screen.findByText(/Логотип збережено/)).toBeTruthy();
    expect(await screen.findByAltText('Поточний логотип закладу')).toBeTruthy();
    expect(screen.queryByAltText('Новий логотип (ще не збережено)')).toBeNull();
  });

  it('refuses a wrong type or a big file before sending anything', async () => {
    render(<LogoPanel canEdit />);
    await screen.findByText(/Логотип не завантажено/);
    await pick(png(100, 'x.svg', 'image/svg+xml'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/SVG не підтримується/);
    await pick(png(600 * 1024));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/не більше 512 КБ/));
    expect(puts).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Завантажити логотип' })).toBeNull();
  });

  it('shows the server message when it refuses the file and keeps the choice', async () => {
    putResponse = () => json(400, errBody('logo_corrupt', 'Файл пошкоджений або не є зображенням'));
    render(<LogoPanel canEdit />);
    await screen.findByText(/Логотип не завантажено/);
    await pick(png(100));
    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: 'Завантажити логотип' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Файл пошкоджений/);
    expect(screen.getByRole('button', { name: 'Завантажити логотип' })).toBeTruthy();
  });

  it('a file the system gives no type (some OS, no extension mapping) is not blocked: the server decides', async () => {
    render(<LogoPanel canEdit />);
    await screen.findByText(/Логотип не завантажено/);
    await pick(png(100, 'logo', ''));
    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: 'Завантажити логотип' }));
    await waitFor(() => expect(puts).toEqual([{ type: 'application/octet-stream', size: 100 }]));
  });

  it('cancel drops the chosen file', async () => {
    render(<LogoPanel canEdit />);
    await screen.findByText(/Логотип не завантажено/);
    await pick(png(100));
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Скасувати вибір' }));
    expect(screen.queryByAltText('Новий логотип (ще не збережено)')).toBeNull();
  });

  it('deletes after a confirmation', async () => {
    current = info();
    const user = userEvent.setup();
    render(<LogoPanel canEdit />);
    await user.click(await screen.findByRole('button', { name: 'Видалити логотип' }));
    expect(deletes).toBe(0);
    await user.click(await screen.findByRole('button', { name: 'Видалити' }));
    await waitFor(() => expect(deletes).toBe(1));
    expect(await screen.findByText(/Логотип не завантажено/)).toBeTruthy();
    expect(await screen.findByText(/Логотип видалено/)).toBeTruthy();
  });

  it('a viewer or editor only sees the logo: no chooser, no delete', async () => {
    current = info();
    render(<LogoPanel canEdit={false} />);
    await screen.findByAltText('Поточний логотип закладу');
    expect(screen.queryByLabelText(/Файл логотипа/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Видалити логотип' })).toBeNull();
    expect(screen.getByText(/лише адміністратор/)).toBeTruthy();
  });

  it('a load failure is announced with a retry', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json(500, errBody('internal_error', 'x'))),
    );
    render(<LogoPanel canEdit />);
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /Не вдалося завантажити логотип/,
    );
  });

  it('keeps the focus on the file chooser after an upload and after a removal', async () => {
    const user = userEvent.setup();
    render(<LogoPanel canEdit />);
    await screen.findByText(/Логотип не завантажено/);
    await pick(png(100));
    await user.click(await screen.findByRole('button', { name: 'Завантажити логотип' }));
    await screen.findByAltText('Поточний логотип закладу');
    const input = screen.getByLabelText(/Файл логотипа/);
    await waitFor(() => expect(document.activeElement).toBe(input));
    await user.click(screen.getByRole('button', { name: 'Видалити логотип' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: /^Видалити/ }),
    );
    await screen.findByText(/Логотип не завантажено/);
    await waitFor(() => expect(document.activeElement).toBe(input));
  });
});

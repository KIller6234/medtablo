// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errBody, json } from '../../test/helpers.js';
import { BoardViewPanel } from './BoardViewPanel.js';

let stored: { rowsPerPage: number; pageSeconds: number } | null;
let puts: unknown[];
let failPut: boolean;
const view = () => ({
  langs: ['uk'],
  seconds: 15,
  nightReload: true,
  boardView: stored,
  available: [],
});

beforeEach(() => {
  stored = null;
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
      stored = (puts.at(-1) as { boardView: typeof stored }).boardView;
      return json(200, view());
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const rows = () => screen.findByLabelText(/Рядків на сторінці/) as Promise<HTMLInputElement>;
const secs = () => screen.findByLabelText(/Період гортання/) as Promise<HTMLInputElement>;

describe('BoardViewPanel (R1.7)', () => {
  it('not saved yet: shows 7 and 10 as hints, tells the limits, and Save is available (an explicit 7 is a value)', async () => {
    render(<BoardViewPanel canEdit />);
    expect((await rows()).value).toBe('7');
    expect((await secs()).value).toBe('10');
    expect(screen.getByText(/від 3 до 15/)).toBeTruthy();
    expect(screen.getByText(/від 5 до 60/).textContent).toContain('підказка');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Зберегти' }));
    await waitFor(() => expect(puts).toEqual([{ boardView: { rowsPerPage: 7, pageSeconds: 10 } }]));
  });

  it('saves only the two numbers, in their own body', async () => {
    const user = userEvent.setup();
    render(<BoardViewPanel canEdit />);
    const r = await rows();
    await user.clear(r);
    await user.type(r, '12');
    const s = await secs();
    await user.clear(s);
    await user.type(s, '25');
    await user.click(screen.getByRole('button', { name: 'Зберегти' }));
    await waitFor(() =>
      expect(puts).toEqual([{ boardView: { rowsPerPage: 12, pageSeconds: 25 } }]),
    );
    expect(await screen.findByText(/Збережено/)).toBeTruthy();
  });

  it('refuses out-of-range, empty and fractional values locally: no request, message next to the field', async () => {
    const user = userEvent.setup();
    render(<BoardViewPanel canEdit />);
    const r = await rows();
    for (const bad of ['2', '16', '', '7.5']) {
      await user.clear(r);
      if (bad) await user.type(r, bad);
      await user.click(screen.getByRole('button', { name: 'Зберегти' }));
      expect(r.getAttribute('aria-invalid'), bad).toBe('true');
      expect(document.activeElement).toBe(r);
      expect(screen.getByText(/Рядків — ціле число від 3 до 15/)).toBeTruthy();
    }
    await user.clear(r);
    await user.type(r, '8');
    expect(r.getAttribute('aria-invalid')).toBeNull();
    expect(screen.queryByText(/Рядків — ціле число від 3 до 15/)).toBeNull();
    const s = await secs();
    await user.clear(r);
    await user.type(r, '7');
    for (const bad of ['4', '61']) {
      await user.clear(s);
      await user.type(s, bad);
      await user.click(screen.getByRole('button', { name: 'Зберегти' }));
      expect(s.getAttribute('aria-invalid'), bad).toBe('true');
    }
    expect(puts).toEqual([]);
  });

  it('a failed save says so and keeps what was typed', async () => {
    const user = userEvent.setup();
    failPut = true;
    render(<BoardViewPanel canEdit />);
    const r = await rows();
    await user.clear(r);
    await user.type(r, '9');
    await user.click(screen.getByRole('button', { name: 'Зберегти' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(r.value).toBe('9');
  });

  it('without the right to edit the fields are read-only, there is no save button, and it is explained', async () => {
    stored = { rowsPerPage: 11, pageSeconds: 40 };
    render(<BoardViewPanel canEdit={false} />);
    const r = await rows();
    expect(r.value).toBe('11');
    expect(r.readOnly || r.disabled).toBe(true);
    expect((await secs()).value).toBe('40');
    expect(screen.queryByRole('button', { name: 'Зберегти' })).toBeNull();
    expect(screen.getByText(/лише адміністратор/)).toBeTruthy();
  });
});

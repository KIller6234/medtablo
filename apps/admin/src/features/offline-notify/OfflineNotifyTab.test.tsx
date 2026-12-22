// @vitest-environment jsdom
// КК-5: the "Notices" tab: the switch, the threshold and the recipients, saved as one object.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { OfflineNotifyView } from '@medtablo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json } from '../../test/helpers.js';

const checked = (el: HTMLElement) => (el as HTMLInputElement).checked;
const value = (el: HTMLElement) => (el as HTMLInputElement).value;
import OfflineNotifyTab from './OfflineNotifyTab.js';

let view: OfflineNotifyView;
let puts: unknown[];
let failPut: boolean;

beforeEach(() => {
  view = {
    settings: { enabled: false, thresholdMin: 30, recipientIds: [] },
    candidates: [
      { id: 'u1', login: 'owner1', name: 'Марія', role: 'owner' },
      { id: 'u2', login: 'ed1', name: '', role: 'editor' },
    ],
    mailConfigured: true,
  };
  puts = [];
  failPut = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'GET') return json(200, view);
      if (failPut)
        return json(400, { error: { code: 'invalid_recipients', message: 'Лише з поштою' } });
      puts.push(JSON.parse(init!.body as string));
      return json(200, {});
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('OfflineNotifyTab', () => {
  it('shows the defaults: off, 30 minutes, nobody chosen', async () => {
    render(<OfflineNotifyTab />);
    expect(checked(await screen.findByLabelText(/Надсилати листи/))).toBe(false);
    expect(value(screen.getByLabelText(/Скільки хвилин/))).toBe('30');
    expect(checked(screen.getByLabelText(/Марія/))).toBe(false);
    expect(screen.getByText(/лише на пошту/)).toBeTruthy();
  });

  it('saves the switch, the threshold and the chosen recipients', async () => {
    const user = userEvent.setup();
    render(<OfflineNotifyTab />);
    await user.click(await screen.findByLabelText(/Надсилати листи/));
    const minutes = screen.getByLabelText(/Скільки хвилин/);
    await user.clear(minutes);
    await user.type(minutes, '60');
    await user.click(screen.getByLabelText(/ed1/));
    await user.click(screen.getByRole('button', { name: 'Зберегти' }));
    await waitFor(() =>
      expect(puts).toEqual([{ enabled: true, thresholdMin: 60, recipientIds: ['u2'] }]),
    );
    expect(await screen.findByText('Збережено.')).toBeTruthy();
  });

  it('refuses a threshold out of range without a request', async () => {
    const user = userEvent.setup();
    render(<OfflineNotifyTab />);
    const minutes = await screen.findByLabelText(/Скільки хвилин/);
    await user.clear(minutes);
    await user.type(minutes, '5');
    await user.click(screen.getByRole('button', { name: 'Зберегти' }));
    expect((await screen.findByRole('alert')).textContent).toContain('від 15 до 240');
    expect(puts).toEqual([]);
  });

  it('shows the server refusal', async () => {
    const user = userEvent.setup();
    failPut = true;
    render(<OfflineNotifyTab />);
    await user.click(await screen.findByRole('button', { name: 'Зберегти' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Лише з поштою');
  });

  it('warns when the platform has no mail server and when nobody has a confirmed address', async () => {
    view = { ...view, candidates: [], mailConfigured: false };
    render(<OfflineNotifyTab />);
    expect(await screen.findByText(/Поштовий сервер на платформі не налаштовано/)).toBeTruthy();
    expect(screen.getByText(/немає жодного користувача з підтвердженою поштою/)).toBeTruthy();
  });

  it('keeps the existing choice', async () => {
    view = { ...view, settings: { enabled: true, thresholdMin: 120, recipientIds: ['u2'] } };
    render(<OfflineNotifyTab />);
    expect(checked(await screen.findByLabelText(/Надсилати листи/))).toBe(true);
    expect(value(screen.getByLabelText(/Скільки хвилин/))).toBe('120');
    expect(checked(screen.getByLabelText(/ed1/))).toBe(true);
  });
});

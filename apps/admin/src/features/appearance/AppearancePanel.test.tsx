// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Appearance } from '@medtablo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errBody, json } from '../../test/helpers.js';
import { AppearancePanel } from './AppearancePanel.js';

let stored: Appearance;
let puts: unknown[];
let failPut: (() => Response) | null;

beforeEach(() => {
  stored = { theme: 'blue', largeText: false };
  puts = [];
  failPut = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (url === '/api/appearance' && method === 'GET') return json(200, stored);
      if (url === '/api/appearance' && method === 'PUT') {
        puts.push(JSON.parse(init!.body as string));
        if (failPut) return failPut();
        stored = JSON.parse(init!.body as string);
        return json(200, stored);
      }
      throw new Error(`Unmocked ${method} ${url}`);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const radios = () => screen.getAllByRole('radio') as HTMLInputElement[];

describe('AppearancePanel', () => {
  it('shows the stored look and three themes', async () => {
    stored = { theme: 'green', largeText: true };
    render(<AppearancePanel canEdit />);
    await screen.findByRole('group', { name: 'Колірна тема табло' });
    expect(radios().map((r) => r.checked)).toEqual([false, true, false]);
    expect(
      (screen.getByRole('checkbox', { name: /Великі літери/ }) as HTMLInputElement).checked,
    ).toBe(true);
    expect(screen.getByRole('radio', { name: /Контрастна/ })).toBeTruthy();
  });

  it('saves the chosen theme and large letters, then confirms', async () => {
    const user = userEvent.setup();
    render(<AppearancePanel canEdit />);
    await screen.findByRole('group', { name: 'Колірна тема табло' });
    await user.click(screen.getByRole('radio', { name: /Контрастна/ }));
    await user.click(screen.getByRole('checkbox', { name: /Великі літери/ }));
    await user.click(screen.getByRole('button', { name: 'Зберегти' }));
    await waitFor(() => expect(puts).toEqual([{ theme: 'contrast', largeText: true }]));
    expect(await screen.findByText(/Збережено/)).toBeTruthy();
    expect(screen.getByText('Змін немає')).toBeTruthy();
  });

  it('does not send a save without changes', async () => {
    const user = userEvent.setup();
    render(<AppearancePanel canEdit />);
    await screen.findByRole('group', { name: 'Колірна тема табло' });
    const save = screen.getByRole('button', { name: 'Зберегти' });
    expect(save.getAttribute('aria-disabled')).toBe('true');
    await user.click(save);
    expect(puts).toEqual([]);
  });

  it('works from the keyboard: arrows move the theme, Space toggles, Enter saves', async () => {
    const user = userEvent.setup();
    render(<AppearancePanel canEdit />);
    await screen.findByRole('group', { name: 'Колірна тема табло' });
    radios()[0]!.focus();
    await user.keyboard('{ArrowDown}');
    expect(radios()[1]!.checked).toBe(true);
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: /Великі літери/ }));
    await user.keyboard(' ');
    expect(
      (screen.getByRole('checkbox', { name: /Великі літери/ }) as HTMLInputElement).checked,
    ).toBe(true);
    await user.tab();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(puts).toEqual([{ theme: 'green', largeText: true }]));
  });

  it('shows a human error and keeps the draft when saving fails', async () => {
    const user = userEvent.setup();
    failPut = () => json(500, errBody('internal_error', 'Збій сервера'));
    render(<AppearancePanel canEdit />);
    await screen.findByRole('group', { name: 'Колірна тема табло' });
    await user.click(screen.getByRole('radio', { name: /Зелена/ }));
    await user.click(screen.getByRole('button', { name: 'Зберегти' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Не вдалося зберегти');
    expect((screen.getByRole('radio', { name: /Зелена/ }) as HTMLInputElement).checked).toBe(true);
  });

  it('is read-only for editor and viewer: current value as text, no controls', async () => {
    stored = { theme: 'green', largeText: true };
    render(<AppearancePanel canEdit={false} />);
    const cur = await screen.findByText(/Тема: Зелена/);
    expect(cur.textContent).toContain('великі літери: так');
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Зберегти' })).toBeNull();
    expect(screen.getByText(/може лише адміністратор/)).toBeTruthy();
  });

  it('the disabled save button is described by "Змін немає"', async () => {
    render(<AppearancePanel canEdit />);
    await screen.findByRole('group', { name: 'Колірна тема табло' });
    const save = screen.getByRole('button', { name: 'Зберегти' });
    const id = save.getAttribute('aria-describedby')!;
    expect(document.getElementById(id)?.textContent).toBe('Змін немає');
  });

  it('offers a retry when loading fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json(500, errBody('internal_error', 'Збій'))),
    );
    render(<AppearancePanel canEdit />);
    expect((await screen.findByRole('alert')).textContent).toContain('Не вдалося завантажити');
    expect(screen.getByRole('button', { name: 'Спробувати ще раз' })).toBeTruthy();
  });
});

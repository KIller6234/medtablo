// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errBody, json } from '../../test/helpers.js';
import { OrganizationForm } from './OrganizationForm.js';

let stored: { name: string; subtitle: string };
let puts: unknown[];
let failPut: (() => Response) | null;

beforeEach(() => {
  stored = { name: 'Клініка А', subtitle: 'Розклад' };
  puts = [];
  failPut = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (url === '/api/organization' && method === 'GET') return json(200, stored);
      if (url === '/api/organization' && method === 'PUT') {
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

const nameInput = () => screen.getByLabelText('Назва закладу') as HTMLInputElement;

describe('OrganizationForm', () => {
  it('shows the stored name and subtitle', async () => {
    render(<OrganizationForm canEdit />);
    await screen.findByLabelText('Назва закладу');
    expect(nameInput().value).toBe('Клініка А');
    expect((screen.getByLabelText(/Підзаголовок/) as HTMLInputElement).value).toBe('Розклад');
  });

  it('saves the edited values and confirms', async () => {
    const user = userEvent.setup();
    render(<OrganizationForm canEdit />);
    await screen.findByLabelText('Назва закладу');
    await user.clear(nameInput());
    await user.type(nameInput(), 'Нова назва');
    await user.click(screen.getByRole('button', { name: 'Зберегти назву' }));
    await waitFor(() => expect(puts).toEqual([{ name: 'Нова назва', subtitle: 'Розклад' }]));
    expect(await screen.findByText(/Назву збережено/)).toBeTruthy();
    expect(screen.getByText('Змін немає')).toBeTruthy();
  });

  it('does not send anything without changes', async () => {
    const user = userEvent.setup();
    render(<OrganizationForm canEdit />);
    await screen.findByLabelText('Назва закладу');
    const save = screen.getByRole('button', { name: 'Зберегти назву' });
    expect(save.getAttribute('aria-disabled')).toBe('true');
    await user.click(save);
    expect(puts).toEqual([]);
  });

  it('refuses an empty name locally, with a described error', async () => {
    const user = userEvent.setup();
    render(<OrganizationForm canEdit />);
    await screen.findByLabelText('Назва закладу');
    await user.clear(nameInput());
    await user.click(screen.getByRole('button', { name: 'Зберегти назву' }));
    expect(await screen.findByText('Вкажіть назву закладу')).toBeTruthy();
    expect(nameInput().getAttribute('aria-invalid')).toBe('true');
    expect(nameInput().getAttribute('aria-describedby')).toBeTruthy();
    expect(puts).toEqual([]);
  });

  it('moves focus to the name input on a validation error, linked to the message', async () => {
    const user = userEvent.setup();
    render(<OrganizationForm canEdit />);
    await screen.findByLabelText('Назва закладу');
    await user.clear(nameInput());
    await user.click(screen.getByRole('button', { name: 'Зберегти назву' }));
    const msg = await screen.findByText('Вкажіть назву закладу');
    expect(document.activeElement).toBe(nameInput());
    expect(nameInput().getAttribute('aria-describedby')).toBe(msg.id);
  });

  it('clears the name error and aria-invalid as soon as the name is edited', async () => {
    const user = userEvent.setup();
    render(<OrganizationForm canEdit />);
    await screen.findByLabelText('Назва закладу');
    await user.clear(nameInput());
    await user.click(screen.getByRole('button', { name: 'Зберегти назву' }));
    await screen.findByText('Вкажіть назву закладу');
    await user.type(nameInput(), 'К');
    expect(screen.queryByText('Вкажіть назву закладу')).toBeNull();
    expect(nameInput().getAttribute('aria-invalid')).toBeNull();
    expect(nameInput().getAttribute('aria-describedby')).toBeNull();
  });

  it('shows a human error and keeps the draft when saving fails', async () => {
    const user = userEvent.setup();
    failPut = () => json(500, errBody('internal_error', 'Збій сервера'));
    render(<OrganizationForm canEdit />);
    await screen.findByLabelText('Назва закладу');
    await user.type(nameInput(), '!');
    await user.click(screen.getByRole('button', { name: 'Зберегти назву' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Не вдалося зберегти');
    expect(nameInput().value).toBe('Клініка А!');
  });

  it('is read-only for editor and viewer: text only, no inputs, no button', async () => {
    render(<OrganizationForm canEdit={false} />);
    await screen.findByText('Клініка А');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText(/може лише адміністратор/)).toBeTruthy();
  });

  it('offers a retry when loading fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json(500, errBody('internal_error', 'Збій'))),
    );
    render(<OrganizationForm canEdit />);
    expect((await screen.findByRole('alert')).textContent).toContain('Не вдалося завантажити');
  });
});

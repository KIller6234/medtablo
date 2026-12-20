// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Ticker } from '@medtablo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setActiveBranch } from '../../api/client.js';
import { errBody, json } from '../../test/helpers.js';
import { TickerPanel } from './TickerPanel.js';

const EMPTY: Ticker = {
  enabled: false,
  speed: 'normal',
  texts: {},
  floorIds: [],
  from: null,
  to: null,
};
let stored: Ticker;
let puts: unknown[];
let failPut: (() => Response) | null;

beforeEach(() => {
  stored = { ...EMPTY };
  puts = [];
  failPut = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (url === '/api/settings/lang-rotation')
        return json(200, {
          langs: ['uk', 'en'],
          seconds: 15,
          available: [
            { code: 'uk', name: 'Українська' },
            { code: 'en', name: 'English' },
          ],
        });
      if (url.split('?')[0] === '/api/floors') {
        const all = [
          { id: 'f1', number: 1, name: 'Перший', shelter: '', doctors: 0, screens: 0 },
          { id: 'f2', number: 2, name: '', shelter: '', doctors: 0, screens: 0 },
          { id: 'f3', number: 3, name: 'Філіал', shelter: '', doctors: 0, screens: 0 },
        ];
        // A branch header narrows the list, as the server does; f3 sits in another branch.
        const branch = new Headers(init?.headers).get('x-branch-id');
        return json(200, { items: branch ? all.slice(0, 2) : all });
      }
      if (url === '/api/settings/ticker' && method === 'GET') return json(200, stored);
      if (url === '/api/settings/ticker' && method === 'PUT') {
        puts.push(JSON.parse(init!.body as string));
        if (failPut) return failPut();
        stored = JSON.parse(init!.body as string);
        return json(200, stored);
      }
      throw new Error(`Unmocked ${method} ${url}`);
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  setActiveBranch(null);
});

describe('TickerPanel', () => {
  it('keeps zones it does not see unless "all screens" is chosen', async () => {
    stored = { ...EMPTY, enabled: true, texts: { uk: 'a' }, otherZones: true } as Ticker;
    const user = userEvent.setup();
    render(<TickerPanel canEdit />);
    const save = await screen.findByRole('button', { name: 'Зберегти рядок' });
    await user.type(screen.getByLabelText(/Текст: Українська/), 'b');
    await user.click(save);
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toMatchObject({ floorIds: [] });
    expect(puts[0]).not.toHaveProperty('allScreens');
    await user.click(screen.getByRole('radio', { name: 'На всіх екранах закладу' }));
    await user.click(save);
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1]).toMatchObject({ floorIds: [], allScreens: true });
    expect(screen.queryByText(/зони в інших філіях/)).toBeNull();
  });

  it('a limited account only views it and is told about zones of other branches (КК-6)', async () => {
    stored = { ...EMPTY, enabled: true, readOnly: true, otherZones: true } as Ticker;
    render(<TickerPanel canEdit />);
    await screen.findByText(/доступ обмежений філіями/);
    expect(screen.getByText(/зони в інших філіях/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Зберегти рядок' })).toBeNull();
    expect(
      (screen.getByRole('textbox', { name: /Українська/ }) as HTMLElement).matches(':disabled'),
    ).toBe(true);
    const all = screen.getByRole('radio', { name: 'На всіх екранах закладу' }) as HTMLInputElement;
    expect(all.checked).toBe(false);
  });

  it('shows one text field per rotation language with a counter', async () => {
    stored = { ...EMPTY, enabled: true, speed: 'fast', texts: { uk: 'Привіт' } };
    render(<TickerPanel canEdit />);
    const uk = (await screen.findByLabelText(/Текст: Українська/)) as HTMLTextAreaElement;
    expect(uk.value).toBe('Привіт');
    expect(screen.getByLabelText(/Текст: English/)).toBeTruthy();
    expect(screen.getByText('6 / 300 символів')).toBeTruthy();
    expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('fast');
  });

  it('saves enabled, speed and texts; empty ones are dropped by the server schema', async () => {
    const user = userEvent.setup();
    render(<TickerPanel canEdit />);
    await user.type(await screen.findByLabelText(/Текст: Українська/), 'Прийом без черги');
    await user.click(screen.getByRole('checkbox'));
    await user.selectOptions(screen.getByRole('combobox'), 'slow');
    await user.click(screen.getByRole('button', { name: 'Зберегти рядок' }));
    await waitFor(() =>
      expect(puts).toEqual([
        { ...EMPTY, enabled: true, speed: 'slow', texts: { uk: 'Прийом без черги' } },
      ]),
    );
    expect(await screen.findByText(/Рядок збережено/)).toBeTruthy();
    expect(screen.getByText('Змін немає')).toBeTruthy();
  });

  it('shows a preview and an empty note', async () => {
    const user = userEvent.setup();
    const { container } = render(<TickerPanel canEdit />);
    await screen.findByLabelText(/Текст: Українська/);
    expect(screen.getByText(/Текст порожній/)).toBeTruthy();
    await user.type(screen.getByLabelText(/Текст: Українська/), 'Привіт');
    expect(container.querySelector('[data-preview]')!.textContent).toBe('Привіт');
  });

  it('does not send without changes, and flags a text over the limit', async () => {
    const user = userEvent.setup();
    render(<TickerPanel canEdit />);
    await screen.findByLabelText(/Текст: Українська/);
    await user.click(screen.getByRole('button', { name: 'Зберегти рядок' }));
    expect(puts).toEqual([]);
    const field = screen.getByLabelText(/Текст: Українська/);
    await user.click(field);
    await user.paste('я'.repeat(301));
    expect(field.getAttribute('aria-invalid')).toBe('true');
    await user.click(screen.getByRole('button', { name: 'Зберегти рядок' }));
    expect(puts).toEqual([]);
    expect((await screen.findByRole('alert')).textContent).toContain('Не вдалося зберегти');
  });

  it('shows the server error and keeps the draft', async () => {
    failPut = () => json(500, errBody('internal', 'Збій сервера'));
    const user = userEvent.setup();
    render(<TickerPanel canEdit />);
    await user.type(await screen.findByLabelText(/Текст: Українська/), 'abc');
    await user.click(screen.getByRole('button', { name: 'Зберегти рядок' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Збій сервера');
    expect((screen.getByLabelText(/Текст: Українська/) as HTMLTextAreaElement).value).toBe('abc');
  });

  it('read-only for a viewer: disabled controls, no save button', async () => {
    render(<TickerPanel canEdit={false} />);
    const field = (await screen.findByLabelText(/Текст: Українська/)) as HTMLTextAreaElement;
    expect(field.matches(':disabled')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Зберегти рядок' })).toBeNull();
    expect(screen.getByText(/спостерігач лише переглядає/)).toBeTruthy();
  });

  it('shows the period state and saves a period; clear empties a bound', async () => {
    stored = { ...EMPTY, texts: { uk: 'x' }, from: '2020-01-01T10:00', to: '2020-02-01T10:00' };
    const user = userEvent.setup();
    const { container } = render(<TickerPanel canEdit />);
    await screen.findByLabelText('Показувати з');
    expect(
      container.querySelector('[data-period-status]')!.getAttribute('data-period-status'),
    ).toBe('ended');
    expect(screen.getByText(/Завершено/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /Очистити: Показувати до/ }));
    expect(
      container.querySelector('[data-period-status]')!.getAttribute('data-period-status'),
    ).toBe('active');
    await user.click(screen.getByRole('button', { name: 'Зберегти рядок' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toMatchObject({ from: '2020-01-01T10:00', to: null });
  });

  it('a period with the end before the start is refused before sending', async () => {
    stored = { ...EMPTY, texts: { uk: 'x' }, from: '2099-01-01T10:00', to: '2099-02-01T10:00' };
    const user = userEvent.setup();
    render(<TickerPanel canEdit />);
    const to = await screen.findByLabelText('Показувати до');
    await user.clear(to);
    await user.type(to, '2098-01-01T10:00');
    await user.click(screen.getByRole('button', { name: 'Зберегти рядок' }));
    expect(puts).toEqual([]);
    expect((await screen.findByRole('alert')).textContent).toContain('Кінець має бути пізніше');
  });

  it('zones: all screens by default; choosing floors saves their ids', async () => {
    const user = userEvent.setup();
    render(<TickerPanel canEdit />);
    await screen.findByLabelText('Показувати з');
    expect((screen.getByLabelText('На всіх екранах закладу') as HTMLInputElement).checked).toBe(
      true,
    );
    await user.click(screen.getByLabelText('Лише на екранах вибраних поверхів'));
    await user.click(screen.getByLabelText(/Поверх 2/));
    await user.type(screen.getByLabelText(/Текст: Українська/), 'a');
    await user.click(screen.getByRole('button', { name: 'Зберегти рядок' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toMatchObject({ floorIds: ['f1', 'f2'] });
  });

  it('a deleted floor is dropped from the draft; none left = warning, no silent "all screens"', async () => {
    stored = { ...EMPTY, texts: { uk: 'x' }, floorIds: ['gone'] };
    const user = userEvent.setup();
    render(<TickerPanel canEdit />);
    expect(await screen.findByText(/видалено: поки зони не вибрано/)).toBeTruthy();
    expect(
      (screen.getByLabelText('Лише на екранах вибраних поверхів') as HTMLInputElement).checked,
    ).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Зберегти рядок' }));
    expect(puts).toEqual([]);
    expect(await screen.findByText(/Виберіть хоча б один поверх/)).toBeTruthy();
    await user.click(screen.getByLabelText(/Поверх 2/));
    await user.click(screen.getByRole('button', { name: 'Зберегти рядок' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toMatchObject({ floorIds: ['f2'] });
  });

  it('a deleted floor among live ones is pruned and saved without it', async () => {
    stored = { ...EMPTY, texts: { uk: 'x' }, floorIds: ['f1', 'gone'] };
    const user = userEvent.setup();
    render(<TickerPanel canEdit />);
    await screen.findByLabelText('Показувати з');
    await user.click(screen.getByRole('button', { name: 'Зберегти рядок' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toMatchObject({ floorIds: ['f1'] });
  });

  it('a zone on a floor of another branch survives a save (the ticker is a clinic setting)', async () => {
    setActiveBranch('branch-a');
    stored = { ...EMPTY, texts: { uk: 'x' }, floorIds: ['f1', 'f3'] };
    const user = userEvent.setup();
    render(<TickerPanel canEdit />);
    await screen.findByLabelText('Показувати з');
    await user.type(screen.getByLabelText(/Текст: Українська/), 'a');
    await user.click(screen.getByRole('button', { name: 'Зберегти рядок' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toMatchObject({ floorIds: ['f1', 'f3'] });
  });

  it('says that anyone in the room can read the line', async () => {
    render(<TickerPanel canEdit />);
    expect(await screen.findByText(/бачить будь-хто в приміщенні/)).toBeTruthy();
  });
});

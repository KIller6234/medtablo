// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errBody, json } from '../../test/helpers.js';
import { LangRotationPanel } from './LangRotationPanel.js';

const AVAILABLE = [
  { code: 'uk', name: 'Українська' },
  { code: 'en', name: 'English' },
  { code: 'de', name: 'Deutsch' },
];
let stored: { langs: string[]; seconds: number; available: typeof AVAILABLE };
let puts: unknown[];
let failPut: (() => Response) | null;
let failGet: boolean;

beforeEach(() => {
  stored = { langs: ['uk', 'en'], seconds: 15, available: AVAILABLE };
  puts = [];
  failPut = null;
  failGet = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (url !== '/api/settings/lang-rotation') throw new Error(`Unmocked ${method} ${url}`);
      if (method === 'GET')
        return failGet ? json(500, errBody('internal_error', 'x')) : json(200, stored);
      puts.push(JSON.parse(init!.body as string));
      if (failPut) return failPut();
      stored = { ...stored, ...JSON.parse(init!.body as string) };
      return json(200, stored);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const seconds = () => screen.getByLabelText('Змінювати мову кожні, с') as HTMLInputElement;
const box = (name: RegExp | string) => screen.getByRole('checkbox', { name }) as HTMLInputElement;
const save = () => screen.getByRole('button', { name: 'Зберегти мови' });
const order = () => screen.getAllByRole('checkbox').map((c) => c.getAttribute('data-code') ?? '');

describe('LangRotationPanel', () => {
  it('lists the chosen languages first in rotation order, then the others, with the interval', async () => {
    stored = { ...stored, langs: ['en', 'uk'] };
    render(<LangRotationPanel canEdit />);
    await screen.findByLabelText('Змінювати мову кожні, с');
    expect(order()).toEqual(['en', 'uk', 'de']);
    expect(box(/English/).checked).toBe(true);
    expect(box(/Deutsch/).checked).toBe(false);
    expect(seconds().value).toBe('15');
    expect(screen.getByText(/Мови змінюються по колу: English, Українська/)).toBeTruthy();
  });

  it('adds a language to the end, saves the order and the interval, then confirms', async () => {
    const user = userEvent.setup();
    render(<LangRotationPanel canEdit />);
    await screen.findByLabelText('Змінювати мову кожні, с');
    await user.click(box(/Deutsch/));
    await user.clear(seconds());
    await user.type(seconds(), '30');
    await user.click(save());
    await waitFor(() => expect(puts).toEqual([{ langs: ['uk', 'en', 'de'], seconds: 30 }]));
    expect(await screen.findByText(/Збережено\. Табло оновиться/)).toBeTruthy();
    expect(screen.getByText('Змін немає')).toBeTruthy();
  });

  it('unchecking removes it; a single language says there is no rotation', async () => {
    const user = userEvent.setup();
    render(<LangRotationPanel canEdit />);
    await screen.findByLabelText('Змінювати мову кожні, с');
    await user.click(box(/English/));
    expect(screen.getByText(/лише її, без чергування/)).toBeTruthy();
    await user.click(save());
    await waitFor(() => expect(puts).toEqual([{ langs: ['uk'], seconds: 15 }]));
  });

  it('reorders with buttons; focus follows the moved item; the edges cannot move further', async () => {
    const user = userEvent.setup();
    render(<LangRotationPanel canEdit />);
    await screen.findByLabelText('Змінювати мову кожні, с');
    expect(
      screen
        .getByRole('button', { name: 'Перемістити «Українська» вище' })
        .hasAttribute('disabled'),
    ).toBe(true);
    expect(screen.queryByRole('button', { name: /«Deutsch»/ })).toBeNull(); // not chosen: no buttons
    await user.click(screen.getByRole('button', { name: 'Перемістити «English» вище' }));
    expect(order()).toEqual(['en', 'uk', 'de']);
    // English is first now: its "up" is disabled, focus moved to its "down" button.
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Перемістити «English» нижче' }),
    );
    expect(await screen.findByText('«English» тепер на позиції 1 з 2')).toBeTruthy();
    await user.click(save());
    await waitFor(() => expect(puts).toEqual([{ langs: ['en', 'uk'], seconds: 15 }]));
  });

  it('keeps focus on the toggled checkbox when the list reorders, and announces it', async () => {
    const user = userEvent.setup();
    render(<LangRotationPanel canEdit />);
    await screen.findByLabelText('Змінювати мову кожні, с');
    // Unchecking English moves it below the chosen ones; checking Deutsch moves it up.
    await user.click(box(/Deutsch/));
    expect(order()).toEqual(['uk', 'en', 'de']);
    expect(document.activeElement).toBe(box(/Deutsch/));
    expect(await screen.findByText('«Deutsch» додано: позиція 3 з 3')).toBeTruthy();
    await user.click(box(/Українська/));
    expect(order()).toEqual(['en', 'de', 'uk']);
    expect(document.activeElement).toBe(box(/Українська/));
    expect(await screen.findByText('«Українська» прибрано з показу')).toBeTruthy();
  });

  it('works from the keyboard alone (space toggles, enter activates a move)', async () => {
    const user = userEvent.setup();
    render(<LangRotationPanel canEdit />);
    await screen.findByLabelText('Змінювати мову кожні, с');
    box(/Deutsch/).focus();
    await user.keyboard(' ');
    expect(box(/Deutsch/).checked).toBe(true);
    screen.getByRole('button', { name: 'Перемістити «Deutsch» вище' }).focus();
    await user.keyboard('{Enter}');
    expect(order()).toEqual(['uk', 'de', 'en']);
  });

  it('does not send anything without changes', async () => {
    const user = userEvent.setup();
    render(<LangRotationPanel canEdit />);
    await screen.findByLabelText('Змінювати мову кожні, с');
    expect(save().getAttribute('aria-disabled')).toBe('true');
    await user.click(save());
    expect(puts).toEqual([]);
  });

  it.each(['9', '61', '', '1.5', 'abc', '-20'])(
    'refuses %j seconds locally with a linked error and focus',
    async (value) => {
      const user = userEvent.setup();
      render(<LangRotationPanel canEdit />);
      await screen.findByLabelText('Змінювати мову кожні, с');
      await user.clear(seconds());
      if (value) await user.type(seconds(), value);
      await user.click(save());
      const msg = await screen.findByText('Вкажіть ціле число секунд від 10 до 60.');
      expect(seconds().getAttribute('aria-invalid')).toBe('true');
      expect(seconds().getAttribute('aria-describedby')).toContain(msg.id);
      expect(document.activeElement).toBe(seconds());
      expect(puts).toEqual([]);
    },
  );

  it('accepts the bounds 10 and 60', async () => {
    const user = userEvent.setup();
    render(<LangRotationPanel canEdit />);
    await screen.findByLabelText('Змінювати мову кожні, с');
    for (const v of ['10', '60']) {
      await user.clear(seconds());
      await user.type(seconds(), v);
      await user.click(save());
      await waitFor(() => expect(puts.at(-1)).toEqual({ langs: ['uk', 'en'], seconds: Number(v) }));
    }
  });

  it('refuses an empty choice with an alert and puts focus on the first checkbox', async () => {
    const user = userEvent.setup();
    render(<LangRotationPanel canEdit />);
    await screen.findByLabelText('Змінювати мову кожні, с');
    await user.click(box(/English/));
    await user.click(box(/Українська/));
    await user.click(save());
    expect((await screen.findByText('Оберіть хоча б одну мову.')).id).toBeTruthy();
    expect(document.activeElement).toBe(screen.getAllByRole('checkbox')[0]);
    expect(puts).toEqual([]);
  });

  it('shows a server refusal and keeps the draft', async () => {
    const user = userEvent.setup();
    failPut = () => json(400, errBody('language_unavailable', 'Мова не знайдена або вимкнена'));
    render(<LangRotationPanel canEdit />);
    await screen.findByLabelText('Змінювати мову кожні, с');
    await user.click(box(/Deutsch/));
    await user.click(save());
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Не вдалося зберегти: Мова не знайдена або вимкнена',
    );
    expect(box(/Deutsch/).checked).toBe(true);
  });

  it('is read-only without the admin role: a summary, no controls', async () => {
    render(<LangRotationPanel canEdit={false} />);
    await screen.findByText(/Змінювати мови табло може лише адміністратор/);
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.queryByRole('button')).toBeNull();
    const cur = document.querySelector('[data-lang-current]')!;
    expect(cur.textContent).toContain('Українська, English');
    expect(cur.textContent).toContain('15');
  });

  it('a failed load offers a retry', async () => {
    const user = userEvent.setup();
    failGet = true;
    render(<LangRotationPanel canEdit />);
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(/Не вдалося завантажити налаштування мов/)).toBeTruthy();
    failGet = false;
    await user.click(within(alert).getByRole('button', { name: 'Спробувати ще раз' }));
    expect(await screen.findByLabelText('Змінювати мову кожні, с')).toBeTruthy();
  });

  it('labels: the group is a named fieldset and the interval has a hint', async () => {
    render(<LangRotationPanel canEdit />);
    await screen.findByLabelText('Змінювати мову кожні, с');
    expect(screen.getByRole('group', { name: 'Які мови показувати' })).toBeTruthy();
    expect(seconds().getAttribute('min')).toBe('10');
    expect(seconds().getAttribute('max')).toBe('60');
    expect(screen.getByText('Ціле число від 10 до 60.').id).toBe(
      seconds().getAttribute('aria-describedby')!.split(' ')[0],
    );
  });
});

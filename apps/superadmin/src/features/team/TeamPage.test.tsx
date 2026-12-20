// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sectionsFor } from '../../app/sections.js';
import { errBody, json, mockApi } from '../../test/helpers.js';
import { TeamPage } from './TeamPage.js';

const person = (over: Record<string, unknown>) => ({
  id: 'me',
  email: 'me@platform.test',
  name: 'Я',
  role: 'owner',
  state: 'active',
  canImpersonate: true,
  lastLoginAt: '2026-12-20T08:00:00.000Z',
  linkExpiresAt: null,
  ...over,
});
const ITEMS = [
  person({}),
  person({
    id: 'm1',
    email: 'olha@platform.test',
    name: 'Ольга',
    role: 'manager',
    canImpersonate: false,
    lastLoginAt: null,
  }),
  person({ id: 'm2', email: 'old@platform.test', name: 'Петро', state: 'disabled' }),
];
const list = () => json(200, { selfId: 'me', items: ITEMS });
const LINK = 'https://super.example.org/admin/setup#token=abc';
const issued = () =>
  json(201, {
    user: person({ id: 'n', email: 'new@platform.test', role: 'manager', state: 'pending' }),
    link: LINK,
    expiresAt: '2026-12-20T09:00:00.000Z',
    delivery: 'not_configured',
  });

const row = async (email: string) => {
  const cell = await screen.findByRole('rowheader', { name: new RegExp(`^${email}`) });
  return cell.closest('tr')!;
};
const dialog = () => screen.getByRole('dialog');
const sent = (fn: ReturnType<typeof mockApi>, key: string) =>
  fn.mock.calls
    .filter(([url, init]) => `${init?.method ?? 'GET'} ${url}` === key)
    .map(([, init]) => JSON.parse(String(init!.body)) as unknown);

afterEach(() => vi.unstubAllGlobals());

describe('«Команда»', () => {
  it('is a section of the owner only', () => {
    expect(sectionsFor('owner').map((s) => s.id)).toContain('team');
    expect(sectionsFor('manager').map((s) => s.id)).not.toContain('team');
  });

  it('lists people and offers only the actions that fit each one', async () => {
    mockApi({ 'GET /api/platform/team': list });
    render(<TeamPage />);
    const self = await row('me@platform.test');
    expect(within(self).getByText('(це ви)')).toBeTruthy();
    expect(within(self).queryByRole('button', { name: /Вимкнути|Скинути/ })).toBeNull();
    const manager = await row('olha@platform.test');
    expect(within(manager).getByText('ще не входив')).toBeTruthy();
    expect(within(manager).getByRole('button', { name: /^Дозволити кабінети/ })).toBeTruthy();
    expect(within(manager).getByRole('button', { name: /^Вимкнути/ })).toBeTruthy();
    const off = await row('old@platform.test');
    expect(within(off).getByRole('button', { name: /^Увімкнути/ })).toBeTruthy();
    expect(within(off).queryByRole('button', { name: /^Вимкнути/ })).toBeNull();
  });

  it('filters by text, role and state', async () => {
    mockApi({ 'GET /api/platform/team': list });
    render(<TeamPage />);
    await row('me@platform.test');
    await userEvent.type(screen.getByLabelText('Пошук за email або ім’ям'), 'ольг');
    expect(screen.getAllByRole('row')).toHaveLength(2);
    await userEvent.selectOptions(screen.getByLabelText('Стан'), 'disabled');
    expect(screen.getByText('За цими умовами нікого немає.')).toBeTruthy();
  });

  it('adds a person, shows the link once and forgets it on close', async () => {
    const fn = mockApi({ 'GET /api/platform/team': list, 'POST /api/platform/team': issued });
    render(<TeamPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Додати співробітника' }));
    await userEvent.type(within(dialog()).getByLabelText('Причина'), 'найняли');
    const submit = () =>
      userEvent.click(within(dialog()).getByRole('button', { name: /Створити/ }));
    await submit();
    expect(within(dialog()).getByText('Введіть правильний email')).toBeTruthy();
    expect(sent(fn, 'POST /api/platform/team')).toHaveLength(0);
    await userEvent.type(within(dialog()).getByLabelText('Email'), 'new@platform.test');
    await userEvent.type(within(dialog()).getByLabelText('Ім’я'), 'Нова');
    await submit();
    const field = await screen.findByLabelText<HTMLTextAreaElement>(
      'Посилання для налаштування входу',
    );
    expect(field.value).toBe(LINK);
    expect(sent(fn, 'POST /api/platform/team')).toEqual([
      { email: 'new@platform.test', name: 'Нова', role: 'manager', reason: 'найняли' },
    ]);
    expect(within(dialog()).getByText(/Пошту не налаштовано/)).toBeTruthy();
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Готово' }));
    expect(screen.queryByDisplayValue(LINK)).toBeNull();
  });

  it('will not send a change without a reason, and shows the server refusal', async () => {
    const fn = mockApi({
      'GET /api/platform/team': list,
      'POST /api/platform/team/m1/disable': () =>
        json(409, errBody('last_owner', 'Це останній активний власник платформи')),
    });
    render(<TeamPage />);
    const manager = await row('olha@platform.test');
    await userEvent.click(within(manager).getByRole('button', { name: /^Вимкнути/ }));
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Вимкнути' }));
    expect(sent(fn, 'POST /api/platform/team/m1/disable')).toHaveLength(0);
    await userEvent.type(within(dialog()).getByLabelText('Причина'), 'звільнення');
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Вимкнути' }));
    await waitFor(() =>
      expect(within(dialog()).getByRole('alert').textContent).toContain('останній активний'),
    );
  });

  it('shows no link when the letter went out', async () => {
    mockApi({
      'GET /api/platform/team': list,
      'POST /api/platform/team/m1/reset': () =>
        json(200, {
          user: person({ id: 'm1', email: 'olha@platform.test', state: 'pending' }),
          expiresAt: '2026-12-20T09:00:00.000Z',
          delivery: 'sent',
        }),
    });
    render(<TeamPage />);
    const manager = await row('olha@platform.test');
    await userEvent.click(within(manager).getByRole('button', { name: /^Скинути вхід/ }));
    await userEvent.type(within(dialog()).getByLabelText('Причина'), 'r');
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Скинути вхід' }));
    expect(await screen.findByText(/Лист із посиланням надіслано на olha/)).toBeTruthy();
    expect(screen.queryByLabelText('Посилання для налаштування входу')).toBeNull();
    expect(within(dialog()).queryByRole('button', { name: 'Скопіювати' })).toBeNull();
  });

  it('words the dialogs by the state, and offers the cabinet right to active managers only', async () => {
    const waiting = person({
      id: 'p',
      email: 'wait@platform.test',
      role: 'manager',
      state: 'pending',
      canImpersonate: false,
    });
    const off = person({
      id: 'o',
      email: 'gone@platform.test',
      role: 'manager',
      state: 'disabled',
      canImpersonate: false,
    });
    mockApi({
      'GET /api/platform/team': () => json(200, { selfId: 'me', items: [waiting, off] }),
    });
    render(<TeamPage />);
    const pending = await row('wait@platform.test');
    expect(screen.queryByRole('button', { name: /кабінети/ })).toBeNull();
    const open = async (scope: HTMLElement, name: RegExp) =>
      userEvent.click(within(scope).getByRole('button', { name }));
    const close = () =>
      userEvent.click(within(dialog()).getByRole('button', { name: 'Скасувати' }));
    await open(pending, /^Відкликати посилання/);
    expect(dialog().textContent).toContain('Відкликати посилання: wait@platform.test');
    expect(dialog().textContent).toContain('Надіслане посилання перестане діяти');
    await close();
    await open(pending, /^Нове посилання/);
    expect(dialog().textContent).toContain('Нове посилання: wait@platform.test');
    expect(dialog().textContent).not.toContain('перестануть діяти, усі сеанси');
    await close();
    await open(await row('gone@platform.test'), /^Скинути вхід/);
    expect(dialog().textContent).toContain('знову стане активним');
  });

  it('never offers the current role; a manager is the default where possible', async () => {
    mockApi({ 'GET /api/platform/team': list });
    render(<TeamPage />);
    for (const [email, offered] of [
      ['old@platform.test', 'manager'],
      ['olha@platform.test', 'owner'],
    ] as const) {
      const person = await row(email);
      await userEvent.click(within(person).getByRole('button', { name: /^Змінити роль/ }));
      const select = within(dialog()).getByLabelText<HTMLSelectElement>('Роль');
      expect([...select.options].map((o) => o.value)).toEqual([offered]);
      expect(select.value).toBe(offered);
      await userEvent.click(within(dialog()).getByRole('button', { name: 'Скасувати' }));
    }
  });

  it('after disabling says so and keeps the focus on the row', async () => {
    let off = false;
    mockApi({
      'GET /api/platform/team': () =>
        json(200, {
          selfId: 'me',
          items: ITEMS.map((u) => (u.id === 'm1' && off ? { ...u, state: 'disabled' } : u)),
        }),
      'POST /api/platform/team/m1/disable': () => {
        off = true;
        return json(200, { user: ITEMS[1] });
      },
    });
    render(<TeamPage />);
    const manager = await row('olha@platform.test');
    await userEvent.click(within(manager).getByRole('button', { name: /^Вимкнути/ }));
    await userEvent.type(within(dialog()).getByLabelText('Причина'), 'r');
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Вимкнути' }));
    await within(manager).findByRole('button', { name: /^Увімкнути/ });
    expect(screen.getByRole('status').textContent).toBe('Вимкнено: olha@platform.test');
    expect(document.activeElement).toBe(
      within(manager).getByRole('button', { name: /^Змінити роль/ }),
    );
  });
});

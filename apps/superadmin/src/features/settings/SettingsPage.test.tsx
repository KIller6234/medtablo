// @vitest-environment jsdom
// СА-12 (ADR 0048): the settings page. The point: a secret is never on the page.
import { PLATFORM_SETTINGS } from '@medtablo/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errBody, json } from '../../test/helpers.js';
import { SettingsPage } from './SettingsPage.js';

const SECRET = 'typed-Secret-value-0123456789';

type Over = Record<string, object>;
const data = (over: Over = {}, flags: Partial<Record<string, unknown>> = {}) => ({
  items: PLATFORM_SETTINGS.map((d) => ({
    key: d.key,
    group: d.group,
    secret: d.secret,
    set: false,
    updatedAt: null,
    updatedBy: null,
    ...over[d.key],
  })),
  canEdit: true,
  secretsAvailable: true,
  mailReady: true,
  mailStatus: {
    state: 'env' as 'env' | 'platform' | 'failed',
    code: undefined as string | undefined,
  },
  ...flags,
});

interface Sent {
  method: string;
  url: string;
  body?: Record<string, unknown>;
}
let sent: Sent[];
let current: ReturnType<typeof data>;
let respond: (call: Sent) => Response | undefined;

function install() {
  sent = [];
  respond = () => undefined;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const call: Sent = {
        method: init?.method ?? 'GET',
        url,
        ...(init?.body ? { body: JSON.parse(String(init.body)) as Record<string, unknown> } : {}),
      };
      sent.push(call);
      return respond(call) ?? json(200, current);
    }),
  );
}
afterEach(() => vi.unstubAllGlobals());

const group = (name: string) => screen.findByRole('region', { name });

describe('settings page', () => {
  it('shows the four groups, and for a secret only "Задано" / "Не задано", never a value', async () => {
    current = data({
      'mail.password': { set: true, updatedAt: '2026-12-22T10:00:00.000Z', updatedBy: 'o@x.org' },
      'seller.name': { set: true, value: 'ТОВ «Приклад»' },
      'alerts.token': { set: false, envSet: true },
    });
    install();
    render(<SettingsPage />);
    const mail = await group('Пошта');
    expect(within(mail).getByText('Задано')).toBeTruthy();
    expect(within(mail).getByText(/o@x\.org/)).toBeTruthy();
    for (const name of ['Реквізити продавця', 'Платіжний сервіс', 'Зовнішні API']) {
      expect(await group(name)).toBeTruthy();
    }
    const external = await group('Зовнішні API');
    expect(within(external).getAllByText('Не задано')).toHaveLength(2);
    expect(within(external).getByText(/Є в середовищі сервера/)).toBeTruthy();
    expect((screen.getByLabelText('Назва') as HTMLInputElement).value).toBe('ТОВ «Приклад»');
    expect(document.querySelectorAll('input[type="password"]')).toHaveLength(0);
  });

  it('a manager sees the state and no buttons', async () => {
    current = data({ 'mail.password': { set: true } }, { canEdit: false });
    install();
    render(<SettingsPage />);
    await group('Пошта');
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText(/лише власник/)).toBeTruthy();
    expect((screen.getByLabelText('Назва') as HTMLInputElement).readOnly).toBe(true);
  });

  it('says the master key is missing and does not offer to change a secret', async () => {
    current = data({}, { secretsAvailable: false });
    install();
    render(<SettingsPage />);
    expect((await screen.findByRole('alert')).textContent).toContain('PLATFORM_SECRETS_KEY');
    const change = screen.getAllByRole('button', { name: /^Змінити:/ });
    expect(change.length).toBe(4);
    expect(change.every((b) => (b as HTMLButtonElement).disabled)).toBe(true);
  });

  it('changes a secret: an empty password field, the value goes only into the request', async () => {
    current = data({ 'mail.password': { set: true } });
    install();
    render(<SettingsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Змінити: Пароль пошти' }));
    const dialog = await screen.findByRole('dialog');
    const field = within(dialog).getByLabelText('Нове значення') as HTMLInputElement;
    expect(field.type).toBe('password');
    expect(field.value).toBe('');
    expect(field.getAttribute('autocomplete')).toBe('new-password');
    await userEvent.type(field, SECRET);
    await userEvent.type(within(dialog).getByRole('textbox'), 'Новий пароль');
    respond = (c) => (c.method === 'PUT' ? json(200, current) : undefined);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Зберегти' }));
    await waitFor(() => expect(sent.some((c) => c.method === 'PUT')).toBe(true));
    const put = sent.find((c) => c.method === 'PUT')!;
    expect(put.url).toBe('/api/platform/settings/mail.password');
    expect(put.body).toEqual({ value: SECRET, reason: 'Новий пароль' });
    expect((await screen.findByRole('status')).textContent).toContain('Секрет збережено');
    expect(document.body.textContent).not.toContain(SECRET);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('refuses an empty or malformed secret on the page, with the field marked invalid', async () => {
    current = data();
    install();
    render(<SettingsPage />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Змінити: Ключ Ukraine Alarm' }),
    );
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByRole('textbox'), 'причина');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Зберегти' }));
    const field = within(dialog).getByLabelText('Нове значення');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(within(dialog).getByText('Введіть значення.')).toBeTruthy();
    await userEvent.type(field, 'short');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Зберегти' }));
    expect(within(dialog).getByText(/від 16 до 128/)).toBeTruthy();
    expect(sent.filter((c) => c.method === 'PUT')).toHaveLength(0);
    // The typed value is not repeated in the message.
    expect(dialog.textContent).not.toContain('short"');
  });

  it('shows a server error in the dialog and keeps it open', async () => {
    current = data();
    install();
    respond = (c) =>
      c.method === 'PUT'
        ? json(409, errBody('secrets_key_missing', 'На сервері не задано PLATFORM_SECRETS_KEY'))
        : undefined;
    render(<SettingsPage />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Змінити: Ключ платіжного сервісу' }),
    );
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('Нове значення'), 'k'.repeat(12));
    await userEvent.type(within(dialog).getByRole('textbox'), 'причина');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Зберегти' }));
    expect(await within(dialog).findByText(/PLATFORM_SECRETS_KEY/)).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('clears a secret with a reason; the button is only on a secret that is set', async () => {
    current = data({ 'telegram.botToken': { set: true } });
    install();
    render(<SettingsPage />);
    expect(await screen.findAllByRole('button', { name: /^Видалити:/ })).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Видалити: Токен Telegram-бота' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByRole('textbox'), 'Бот закрито');
    respond = (c) => (c.method === 'DELETE' ? json(200, data()) : undefined);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Видалити' }));
    await waitFor(() => expect(sent.some((c) => c.method === 'DELETE')).toBe(true));
    expect(sent.find((c) => c.method === 'DELETE')).toMatchObject({
      url: '/api/platform/settings/telegram.botToken',
      body: { reason: 'Бот закрито' },
    });
  });

  it('marks a secret that no key opens', async () => {
    current = data({ 'payment.apiKey': { set: true, unreadable: true } });
    install();
    render(<SettingsPage />);
    expect(await screen.findByText('Не читається: введіть наново')).toBeTruthy();
  });

  it('validates the open fields on the page and saves only what changed', async () => {
    current = data({ 'seller.name': { set: true, value: 'Стара назва' } });
    install();
    render(<SettingsPage />);
    const panel = await group('Реквізити продавця');
    const iban = within(panel).getByLabelText('IBAN');
    await userEvent.type(iban, 'UA00');
    await userEvent.click(within(panel).getByRole('button', { name: 'Зберегти групу' }));
    expect(iban.getAttribute('aria-invalid')).toBe('true');
    expect(within(panel).getByText(/контрольною сумою/)).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(iban));
    expect(sent.filter((c) => c.method === 'PATCH')).toHaveLength(0);

    await userEvent.clear(iban);
    await userEvent.type(iban, 'UA21 3223 1300 0002 6007 2335 6600 1');
    await userEvent.click(within(panel).getByRole('button', { name: 'Зберегти групу' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByRole('textbox'), 'Нові реквізити');
    respond = (c) => (c.method === 'PATCH' ? json(200, current) : undefined);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Зберегти' }));
    await waitFor(() => expect(sent.some((c) => c.method === 'PATCH')).toBe(true));
    expect(sent.find((c) => c.method === 'PATCH')?.body).toEqual({
      values: { 'seller.iban': 'UA213223130000026007233566001' },
      reason: 'Нові реквізити',
    });
  });

  it('clearing a field sends null; nothing changed says so and sends nothing', async () => {
    current = data({ 'seller.name': { set: true, value: 'Назва' } });
    install();
    render(<SettingsPage />);
    const panel = await group('Реквізити продавця');
    await userEvent.click(within(panel).getByRole('button', { name: 'Зберегти групу' }));
    expect(within(panel).getByText('Змін немає.')).toBeTruthy();
    await userEvent.clear(within(panel).getByLabelText('Назва'));
    await userEvent.click(within(panel).getByRole('button', { name: 'Зберегти групу' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByRole('textbox'), 'очищення');
    respond = (c) => (c.method === 'PATCH' ? json(200, data()) : undefined);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Зберегти' }));
    await waitFor(() => expect(sent.some((c) => c.method === 'PATCH')).toBe(true));
    expect(sent.find((c) => c.method === 'PATCH')?.body?.values).toEqual({ 'seller.name': null });
  });

  it.each([
    [{ delivery: 'sent' }, 'Тестовий лист надіслано'],
    [{ delivery: 'not_configured' }, 'Пошта не налаштована'],
    [{ delivery: 'failed', code: 'EAUTH' }, 'Код помилки: EAUTH'],
  ])('test letter %j is announced', async (answer, text) => {
    current = data();
    install();
    respond = (c) => (c.method === 'POST' ? json(200, answer) : undefined);
    render(<SettingsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Надіслати тестовий лист' }));
    const status = await screen.findByText(new RegExp(text));
    expect(status.closest('[role="status"]')).toBeTruthy();
  });

  it('warns before a change of the mail server drops the stored password', async () => {
    current = data({
      'mail.password': { set: true },
      'mail.host': { set: true, value: 'smtp.a.org' },
    });
    install();
    render(<SettingsPage />);
    const mail = await group('Пошта');
    const host = within(mail).getByLabelText('Сервер пошти (SMTP)');
    await userEvent.clear(host);
    await userEvent.type(host, 'smtp.b.org');
    await userEvent.click(within(mail).getByRole('button', { name: 'Зберегти групу' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('alert').textContent).toContain('пароль пошти буде видалено');
  });

  it('does not warn when there is no stored password, or the change is elsewhere', async () => {
    current = data({ 'seller.name': { set: true, value: 'A' } });
    install();
    render(<SettingsPage />);
    const panel = await group('Реквізити продавця');
    await userEvent.type(within(panel).getByLabelText('Назва'), 'B');
    await userEvent.click(within(panel).getByRole('button', { name: 'Зберегти групу' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('alert')).toBeNull();
  });

  it('says that a refused mail server is not in use, with the class of the failure', async () => {
    current = data({}, { mailStatus: { state: 'failed', code: 'EAUTH' } });
    install();
    render(<SettingsPage />);
    const mail = await group('Пошта');
    expect(within(mail).getByRole('alert').textContent).toMatch(
      /не активовано.*Діє попередній.*EAUTH/,
    );
  });

  it('explains that the mail fields need a host and a sender, and what is only stored', async () => {
    current = data();
    install();
    render(<SettingsPage />);
    expect((await group('Пошта')).textContent).toMatch(/решта полів пошти ігнорується/);
    expect((await group('Платіжний сервіс')).textContent).toMatch(/лише зберігаються/);
    expect((await group('Зовнішні API')).textContent).toMatch(
      /Telegram-бота поки що лише зберігається/,
    );
  });

  it('shows a load error with a retry', async () => {
    current = data();
    install();
    respond = () => json(500, errBody('internal_error', 'Збій сервера'));
    render(<SettingsPage />);
    expect(await screen.findByRole('alert')).toBeTruthy();
  });
});

// @vitest-environment jsdom
// P2.13: the "Листи" tab: built-in text as the start, save, preview with example data, reset.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MAIL_TEMPLATE_DEFAULTS, type MailTemplateList } from '@medtablo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json } from '../../test/helpers.js';
import MailTemplatesTab from './MailTemplatesTab.js';

const KINDS = ['invitation', 'password_reset', 'email_verification'] as const;
const entry = (
  kind: (typeof KINDS)[number],
  uk: { subject: string; body: string; updatedAt: string } | null = null,
) => ({
  kind,
  placeholders: ['orgName', 'link', 'expiresIn'],
  langs: {
    uk: { default: MAIL_TEMPLATE_DEFAULTS[kind].uk, custom: uk },
    en: { default: MAIL_TEMPLATE_DEFAULTS[kind].en, custom: null },
  },
});
let list: MailTemplateList;
let calls: { method: string; url: string; body: unknown }[];

beforeEach(() => {
  list = { limits: { subject: 150, body: 5000 }, items: KINDS.map((k) => entry(k)) };
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (method === 'GET') return json(200, list);
      const body = init?.body ? JSON.parse(init.body as string) : undefined;
      calls.push({ method, url, body });
      if (url.endsWith('/preview')) {
        return json(200, {
          subject: 'Тема-приклад',
          body: body.body.includes('{{link}}') ? 'Текст-приклад https://example.com/x' : '',
          problems: body.body.includes('{{link}}')
            ? []
            : ['У тексті обов’язковий підстановник {{link}}'],
        });
      }
      if (method === 'DELETE') return new Response(null, { status: 204 });
      return json(200, { ...body, updatedAt: '2026-12-20T10:00:00.000Z' });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('MailTemplatesTab', () => {
  it('starts from the built-in text and says so', async () => {
    render(<MailTemplatesTab />);
    const subject = (await screen.findByLabelText('Тема листа')) as HTMLInputElement;
    await waitFor(() => expect(subject.value).toBe(MAIL_TEMPLATE_DEFAULTS.invitation.uk.subject));
    expect(screen.getByText('Зараз надсилається типовий текст.')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Скинути до типового' }).hasAttribute('disabled'),
    ).toBe(true);
  });

  it('saves the edited text and lists the placeholders', async () => {
    const user = userEvent.setup();
    render(<MailTemplatesTab />);
    const body = await screen.findByLabelText('Текст листа');
    await user.clear(body);
    await user.click(body);
    await user.paste('Привіт, {{link}}');
    await user.click(screen.getByRole('button', { name: 'Зберегти' }));
    await waitFor(() => expect(calls[0]).toMatchObject({ method: 'PUT' }));
    expect(calls[0]!.url).toBe('/api/mail-templates/invitation/uk');
    expect(calls[0]!.body).toMatchObject({ body: 'Привіт, {{link}}' });
    expect(screen.getByText('{{orgName}}')).toBeTruthy();
  });

  it('shows the preview and the reasons a text is refused', async () => {
    const user = userEvent.setup();
    render(<MailTemplatesTab />);
    const body = await screen.findByLabelText('Текст листа');
    await user.clear(body);
    await user.click(body);
    await user.paste('без посилання');
    await user.click(screen.getByRole('button', { name: 'Попередній перегляд' }));
    expect((await screen.findByRole('alert')).textContent).toContain('{{link}}');
    await user.clear(body);
    await user.click(body);
    await user.paste('є {{link}}');
    await user.click(screen.getByRole('button', { name: 'Попередній перегляд' }));
    expect(await screen.findByText('Текст-приклад https://example.com/x')).toBeTruthy();
  });

  it('asks before the reset to the built-in text, then sends DELETE', async () => {
    list = {
      ...list,
      items: [
        entry('invitation', {
          subject: 'Своя',
          body: 'Своє {{link}}',
          updatedAt: '2026-12-01T00:00:00.000Z',
        }),
        entry('password_reset'),
        entry('email_verification'),
      ],
    };
    const user = userEvent.setup();
    render(<MailTemplatesTab />);
    expect(((await screen.findByLabelText('Тема листа')) as HTMLInputElement).value).toBe('Своя');
    await user.click(screen.getByRole('button', { name: 'Скинути до типового' }));
    expect(calls).toHaveLength(0);
    await user.click(screen.getAllByRole('button', { name: 'Скинути до типового' }).at(-1)!);
    await waitFor(() => expect(calls[0]).toMatchObject({ method: 'DELETE' }));
  });

  it('switches the kind and the language', async () => {
    const user = userEvent.setup();
    render(<MailTemplatesTab />);
    await user.selectOptions(await screen.findByLabelText('Лист'), 'password_reset');
    await user.selectOptions(screen.getByLabelText('Мова листа'), 'en');
    expect((screen.getByLabelText('Тема листа') as HTMLInputElement).value).toBe(
      MAIL_TEMPLATE_DEFAULTS.password_reset.en.subject,
    );
  });

  it('hides a stale preview when the text changes', async () => {
    const user = userEvent.setup();
    render(<MailTemplatesTab />);
    await user.click(await screen.findByRole('button', { name: 'Попередній перегляд' }));
    expect(await screen.findByText('Текст-приклад https://example.com/x')).toBeTruthy();
    await user.type(screen.getByLabelText('Тема листа'), 'x');
    expect(screen.queryByText('Текст-приклад https://example.com/x')).toBeNull();
  });

  it('asks before a switch that would lose unsaved edits', async () => {
    const user = userEvent.setup();
    render(<MailTemplatesTab />);
    await user.type(await screen.findByLabelText('Тема листа'), 'x');
    await user.selectOptions(screen.getByLabelText('Лист'), 'password_reset');
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect((screen.getByLabelText('Лист') as HTMLSelectElement).value).toBe('invitation');
    await user.click(screen.getByRole('button', { name: 'Скасувати' }));
    expect((screen.getByLabelText('Тема листа') as HTMLInputElement).value).toContain('x');
    await user.selectOptions(screen.getByLabelText('Лист'), 'password_reset');
    await user.click(screen.getByRole('button', { name: 'Відкинути зміни' }));
    expect((screen.getByLabelText('Лист') as HTMLSelectElement).value).toBe('password_reset');
    expect((screen.getByLabelText('Тема листа') as HTMLInputElement).value).toBe(
      MAIL_TEMPLATE_DEFAULTS.password_reset.uk.subject,
    );
  });

  it('says what an English letter falls back to', async () => {
    const user = userEvent.setup();
    render(<MailTemplatesTab />);
    await user.selectOptions(await screen.findByLabelText('Мова листа'), 'en');
    expect(screen.getByText(/український текст закладу/)).toBeTruthy();
  });
});

// @vitest-environment jsdom
// СА-8: the queue of requests, the thread, the answer, the status and the notes.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errBody, json } from '../../test/helpers.js';
import { SupportPage } from './SupportPage.js';

const view = (over: object = {}) => ({
  id: 't1',
  subject: 'Екран не показує розклад',
  category: 'screens',
  status: 'new',
  createdAt: '2026-12-20T10:00:00.000Z',
  lastMessageAt: '2026-12-20T12:00:00.000Z',
  lastMessageBy: 'client',
  createdByName: 'Марія',
  client: { id: 'c1', name: 'Поліклініка №1' },
  messageCount: 2,
  ...over,
});
const detail = (over: object = {}) => ({
  ticket: view(over),
  messages: [
    {
      id: 'm1',
      author: 'client',
      authorName: 'Марія',
      body: '<b>Чорний</b> екран',
      createdAt: '2026-12-20T10:00:00.000Z',
      attachments: [{ id: 'a1', name: 'знімок.png', mime: 'image/png', bytes: 2048 }],
    },
    {
      id: 'm2',
      author: 'team',
      authorName: 'Олена',
      body: 'Перезавантажте.',
      createdAt: '2026-12-20T12:00:00.000Z',
      attachments: [],
    },
  ],
  notes: [
    {
      id: 'n1',
      authorName: 'Іван',
      body: 'Схоже на мережу',
      createdAt: '2026-12-20T12:30:00.000Z',
    },
  ],
});

let calls: { method: string; url: string; body?: Record<string, unknown> }[];
let replyMail: 'sent' | 'none' | 'failed';
let replyError: object | null;

beforeEach(() => {
  calls = [];
  replyMail = 'sent';
  replyError = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body
        ? (JSON.parse(init.body as string) as Record<string, unknown>)
        : undefined;
      calls.push({ method, url, ...(body ? { body } : {}) });
      if (url === '/api/platform/support/clients')
        return json(200, { items: [{ id: 'c1', name: 'Поліклініка №1' }] });
      if (url.startsWith('/api/platform/support/tickets?')) {
        return json(200, { total: 1, page: 1, pageSize: 50, newCount: 3, items: [view()] });
      }
      if (method === 'POST' && url.endsWith('/reply')) {
        return replyError
          ? json(400, replyError)
          : json(200, { status: 'waiting_client', mail: replyMail });
      }
      if (method === 'PATCH') return json(200, { status: 'resolved', changed: true });
      if (method === 'POST' && url.endsWith('/notes')) return json(201, { id: 'n2' });
      if (url === '/api/platform/support/tickets/t1') return json(200, detail());
      throw new Error(`Unmocked request: ${method} ${url}`);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('queue', () => {
  beforeEach(() => {
    window.location.hash = '#/support';
  });

  it('lists the requests with the count of new ones and the status as words', async () => {
    render(<SupportPage />);
    const table = await screen.findByRole('table');
    expect(
      within(table)
        .getByRole('link', { name: /Екран не показує розклад/ })
        .getAttribute('href'),
    ).toBe('#/support/t1');
    expect(within(table).getByText('Нове')).toBeTruthy();
    expect(within(table).getByRole('link', { name: 'Поліклініка №1' }).getAttribute('href')).toBe(
      '#/clients/c1',
    );
    expect(screen.getByText('Нових звернень: 3')).toBeTruthy();
  });

  it('sends the filters to the server', async () => {
    const user = userEvent.setup();
    render(<SupportPage />);
    await screen.findByRole('table');
    await user.selectOptions(screen.getByLabelText('Статус'), 'waiting_client');
    await user.type(screen.getByLabelText(/Пошук/), 'екран');
    await user.click(screen.getByRole('button', { name: 'Знайти' }));
    expect(window.location.hash).toBe(
      '#/support?search=%D0%B5%D0%BA%D1%80%D0%B0%D0%BD&status=waiting_client',
    );
  });
});

describe('thread', () => {
  beforeEach(() => {
    window.location.hash = '#/support/t1';
  });

  it('shows the messages as text with the names of the team, the files and the internal notes', async () => {
    const { container } = render(<SupportPage />);
    const title = await screen.findByRole('heading', {
      level: 2,
      name: 'Екран не показує розклад',
    });
    await waitFor(() => expect(document.activeElement).toBe(title));
    const list = screen.getByRole('list', { name: 'Повідомлення' });
    expect(list.textContent).toContain('Команда: Олена');
    expect(list.textContent).toContain('<b>Чорний</b> екран');
    expect(container.querySelector('li b')).toBeNull();
    expect(screen.getByRole('link', { name: /знімок\.png/ }).getAttribute('href')).toBe(
      '/api/platform/support/attachments/a1',
    );
    expect(screen.getByText('Схоже на мережу')).toBeTruthy();
  });

  it('answers with the chosen status and tells whether the letter went', async () => {
    const user = userEvent.setup();
    render(<SupportPage />);
    await user.type(await screen.findByLabelText('Текст відповіді'), 'Перевірте мережу');
    await user.selectOptions(screen.getByLabelText('Статус після відповіді'), 'in_progress');
    await user.click(screen.getByRole('button', { name: 'Надіслати відповідь' }));
    expect(await screen.findByText(/лист клієнту відправлено/)).toBeTruthy();
    const post = calls.find((c) => c.method === 'POST' && c.url.endsWith('/reply'))!;
    expect(post.body).toEqual({ body: 'Перевірте мережу', status: 'in_progress', attachments: [] });
    expect((screen.getByLabelText('Текст відповіді') as HTMLTextAreaElement).value).toBe('');
  });

  it.each([
    ['none', /немає підтвердженої пошти/],
    ['failed', /не вдалося відправити/],
  ] as const)('says so when the letter is %s', async (mail, text) => {
    replyMail = mail;
    const user = userEvent.setup();
    render(<SupportPage />);
    await user.type(await screen.findByLabelText('Текст відповіді'), 'Відповідь');
    await user.click(screen.getByRole('button', { name: 'Надіслати відповідь' }));
    expect(await screen.findByText(text)).toBeTruthy();
  });

  it('refuses an empty answer and a bad file without a request, binds the message to the field and shows a server refusal', async () => {
    const user = userEvent.setup({ applyAccept: false });
    render(<SupportPage />);
    await user.click(await screen.findByRole('button', { name: 'Надіслати відповідь' }));
    const text = screen.getByLabelText('Текст відповіді');
    await waitFor(() => expect(document.activeElement).toBe(text));
    expect(text.getAttribute('aria-invalid')).toBe('true');
    expect(text.getAttribute('aria-describedby')).toContain('error');
    expect(screen.getByText('Напишіть текст відповіді (до 5000 символів)')).toBeTruthy();
    await user.type(text, 'Ok');
    expect(text.getAttribute('aria-invalid')).toBeNull();
    await user.upload(screen.getByLabelText('Файли'), new File(['x'], 'a.exe'));
    expect(screen.getByText('Додано файлів: 1')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 4, name: 'Обрані файли (1)' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Надіслати відповідь' }));
    const files = screen.getByLabelText('Файли');
    await waitFor(() => expect(document.activeElement).toBe(files));
    expect(files.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText(/лише PNG/)).toBeTruthy();
    expect(calls.some((c) => c.url.endsWith('/reply'))).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Прибрати файл «a.exe»' }));
    replyError = errBody('support_ticket_full', 'У зверненні вже 200 повідомлень');
    await user.click(screen.getByRole('button', { name: 'Надіслати відповідь' }));
    expect((await screen.findByRole('alert')).textContent).toContain('200 повідомлень');
  });

  it('warns to open the files of a client only in the browser', async () => {
    render(<SupportPage />);
    expect((await screen.findByRole('note')).textContent).toContain('лише в браузері');
  });

  it('refuses an empty note with the message bound to the field', async () => {
    const user = userEvent.setup();
    render(<SupportPage />);
    await user.click(await screen.findByRole('button', { name: 'Додати нотатку' }));
    const note = screen.getByLabelText('Нова нотатка');
    await waitFor(() => expect(document.activeElement).toBe(note));
    expect(note.getAttribute('aria-invalid')).toBe('true');
    expect(calls.some((c) => c.url.endsWith('/notes'))).toBe(false);
  });

  it('changes the status and adds a note', async () => {
    const user = userEvent.setup();
    render(<SupportPage />);
    await user.selectOptions(await screen.findByLabelText('Статус звернення'), 'resolved');
    await user.click(screen.getByRole('button', { name: 'Змінити статус' }));
    expect(await screen.findByText('Статус змінено.')).toBeTruthy();
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ status: 'resolved' });
    await user.type(screen.getByLabelText('Нова нотатка'), 'Передано технікам');
    await user.click(screen.getByRole('button', { name: 'Додати нотатку' }));
    expect(await screen.findByText('Нотатку додано.')).toBeTruthy();
    expect(calls.find((c) => c.url.endsWith('/notes'))?.body).toEqual({
      body: 'Передано технікам',
    });
  });
});

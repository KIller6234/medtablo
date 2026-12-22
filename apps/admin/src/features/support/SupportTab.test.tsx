// @vitest-environment jsdom
// КК-7: the "Підтримка" tab: the list, a new request with files, the thread and a reply.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errBody, json } from '../../test/helpers.js';
import SupportTab from './SupportTab.js';

const ticket = (over: object = {}) => ({
  id: 't1',
  subject: 'Екран не показує розклад',
  category: 'screens',
  status: 'waiting_client',
  createdAt: '2026-12-20T10:00:00.000Z',
  lastMessageAt: '2026-12-20T12:00:00.000Z',
  lastMessageBy: 'team',
  createdByName: 'Марія',
  ...over,
});
const detail = (over: object = {}) => ({
  ticket: ticket(over),
  canWrite: true,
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
      authorName: null,
      body: 'Перезавантажте екран.',
      createdAt: '2026-12-20T12:00:00.000Z',
      attachments: [],
    },
  ],
});

let posts: { url: string; body: Record<string, unknown> }[];
let postStatus: { status: number; body: unknown } | null;
let items: ReturnType<typeof ticket>[];

beforeEach(() => {
  posts = [];
  postStatus = null;
  items = [ticket()];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push({ url, body: JSON.parse(init.body as string) as Record<string, unknown> });
        if (postStatus) return json(postStatus.status, postStatus.body);
        return url.endsWith('/messages')
          ? json(201, { status: 'in_progress' })
          : json(201, { id: 't2' });
      }
      if (url === '/api/support/tickets') return json(200, { items, canWrite: true });
      return json(
        200,
        detail(url.endsWith('/t2') ? { id: 't2', status: 'new', subject: 'Нове' } : {}),
      );
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const png = () =>
  new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'знімок.png', { type: 'image/png' });

describe('SupportTab list', () => {
  it('shows the requests with their status as words', async () => {
    render(<SupportTab />);
    expect(await screen.findByRole('button', { name: /Екран не показує розклад/ })).toBeTruthy();
    expect(screen.getByText('Чекає вашої відповіді')).toBeTruthy();
    expect(screen.getByText(/Екрани/)).toBeTruthy();
  });

  it('says so when there are none', async () => {
    items = [];
    render(<SupportTab />);
    expect(await screen.findByText(/Звернень ще немає/)).toBeTruthy();
  });
});

describe('SupportTab new request', () => {
  it('refuses short subject, empty text and bad files before any request', async () => {
    // The browser's `accept` hint is not a rule: a file can still be dropped or picked with "all files".
    const user = userEvent.setup({ applyAccept: false });
    render(<SupportTab />);
    await user.click(await screen.findByRole('button', { name: 'Нове звернення' }));
    await user.click(screen.getByRole('button', { name: 'Надіслати' }));
    // The message is bound to its field and the first wrong field has the focus.
    const subject = screen.getByLabelText('Тема');
    expect(document.activeElement).toBe(subject);
    expect(subject.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('textbox', { name: 'Тема', description: /від 3 до 150/ })).toBeTruthy();
    expect(screen.getByLabelText('Опишіть питання').getAttribute('aria-invalid')).toBe('true');
    await user.type(subject, 'Тема звернення');
    expect(subject.getAttribute('aria-invalid')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Надіслати' }));
    expect(document.activeElement).toBe(screen.getByLabelText('Опишіть питання'));
    await user.type(screen.getByLabelText('Опишіть питання'), 'Текст');
    await user.upload(screen.getByLabelText('Файли'), new File(['x'], 'virus.exe'));
    await user.click(screen.getByRole('button', { name: 'Надіслати' }));
    const files = screen.getByLabelText('Файли');
    expect(document.activeElement).toBe(files);
    expect(files.getAttribute('aria-invalid')).toBe('true');
    expect(files.getAttribute('aria-describedby')).toContain('files-err');
    expect(screen.getByText(/лише PNG/)).toBeTruthy();
    expect(posts).toEqual([]);
  });

  it('refuses a file over 2 MB and a fourth file', async () => {
    const user = userEvent.setup();
    render(<SupportTab />);
    await user.click(await screen.findByRole('button', { name: 'Нове звернення' }));
    await user.type(screen.getByLabelText('Тема'), 'Тема звернення');
    await user.type(screen.getByLabelText('Опишіть питання'), 'Текст');
    const big = new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'big.png');
    await user.upload(screen.getByLabelText('Файли'), big);
    await user.click(screen.getByRole('button', { name: 'Надіслати' }));
    expect(await screen.findByText(/більший за 2 МБ/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Прибрати файл «big.png»' }));
    for (let i = 0; i < 4; i += 1) {
      await user.upload(screen.getByLabelText('Файли'), new File(['x'], `f${i}.png`));
    }
    await user.click(screen.getByRole('button', { name: 'Надіслати' }));
    expect(await screen.findByText(/не більше 3 файлів/)).toBeTruthy();
    expect(posts).toEqual([]);
  });

  it('sends the request with a file as base64 and opens the thread', async () => {
    const user = userEvent.setup();
    render(<SupportTab />);
    await user.click(await screen.findByRole('button', { name: 'Нове звернення' }));
    await user.type(screen.getByLabelText('Тема'), '  Нове звернення ');
    await user.selectOptions(screen.getByLabelText('Категорія'), 'access');
    await user.type(screen.getByLabelText('Опишіть питання'), 'Не можу ввійти');
    await user.upload(screen.getByLabelText('Файли'), png());
    await user.click(screen.getByRole('button', { name: 'Надіслати' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.url).toBe('/api/support/tickets');
    expect(posts[0]!.body).toEqual({
      subject: 'Нове звернення',
      category: 'access',
      body: 'Не можу ввійти',
      attachments: [{ name: 'знімок.png', data: 'iVBORw==' }],
    });
    expect(await screen.findByRole('heading', { level: 2, name: 'Нове' })).toBeTruthy();
  });

  it('shows the refusal of the server and keeps what was typed', async () => {
    const user = userEvent.setup();
    postStatus = {
      status: 429,
      body: errBody('support_rate_limited', 'Забагато звернень за годину'),
    };
    render(<SupportTab />);
    await user.click(await screen.findByRole('button', { name: 'Нове звернення' }));
    await user.type(screen.getByLabelText('Тема'), 'Тема звернення');
    await user.type(screen.getByLabelText('Опишіть питання'), 'Текст');
    await user.click(screen.getByRole('button', { name: 'Надіслати' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Забагато звернень');
    expect((screen.getByLabelText('Тема') as HTMLInputElement).value).toBe('Тема звернення');
  });
});

describe('SupportTab thread', () => {
  it('shows the messages as text, the team without a name, and downloads as links', async () => {
    const user = userEvent.setup();
    const { container } = render(<SupportTab />);
    await user.click(await screen.findByRole('button', { name: /Екран не показує розклад/ }));
    const list = await screen.findByRole('list', { name: 'Повідомлення' });
    const rows = within(list)
      .getAllByRole('listitem')
      .filter((li) => li.getAttribute('data-author'));
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('Марія');
    expect(rows[0]!.textContent).toContain('<b>Чорний</b> екран');
    expect(rows[1]!.textContent).toContain('Підтримка МедТабло');
    expect(container.querySelector('b')).toBeNull();
    const link = screen.getByRole('link', { name: /знімок\.png/ });
    expect(link.getAttribute('href')).toBe('/api/support/attachments/a1');
    expect(link.hasAttribute('download')).toBe(true);
    expect(screen.getByText('Підтримка чекає вашої відповіді.')).toBeTruthy();
    const title = screen.getByRole('heading', { level: 2, name: 'Екран не показує розклад' });
    await waitFor(() => expect(document.activeElement).toBe(title));
  });

  it('sends a reply and clears the field', async () => {
    const user = userEvent.setup();
    render(<SupportTab />);
    await user.click(await screen.findByRole('button', { name: /Екран не показує розклад/ }));
    await user.type(await screen.findByLabelText('Ваша відповідь'), 'Дякую, допомогло');
    await user.click(screen.getByRole('button', { name: 'Надіслати відповідь' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toEqual({
      url: '/api/support/tickets/t1/messages',
      body: { body: 'Дякую, допомогло', attachments: [] },
    });
    expect(await screen.findByText('Відповідь надіслано.')).toBeTruthy();
    expect((screen.getByLabelText('Ваша відповідь') as HTMLTextAreaElement).value).toBe('');
  });

  it('refuses an empty reply without a request', async () => {
    const user = userEvent.setup();
    render(<SupportTab />);
    await user.click(await screen.findByRole('button', { name: /Екран не показує розклад/ }));
    await user.click(await screen.findByRole('button', { name: 'Надіслати відповідь' }));
    const reply = screen.getByLabelText('Ваша відповідь');
    expect(document.activeElement).toBe(reply);
    expect(reply.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText(/Напишіть текст/)).toBeTruthy();
    expect(posts).toEqual([]);
  });
});

describe('accessibility of the forms', () => {
  it('keeps the buttons and the file input reachable while sending (aria-disabled, no second send)', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const real = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'POST') await gate;
        return real(url, init);
      }),
    );
    const user = userEvent.setup();
    render(<SupportTab />);
    await user.click(await screen.findByRole('button', { name: 'Нове звернення' }));
    await user.type(screen.getByLabelText('Тема'), 'Тема звернення');
    await user.type(screen.getByLabelText('Опишіть питання'), 'Текст');
    await user.upload(screen.getByLabelText('Файли'), png());
    const send = screen.getByRole('button', { name: 'Надіслати' });
    await user.click(send);
    const sending = await screen.findByRole('button', { name: 'Надсилаємо…' });
    expect(sending.getAttribute('aria-disabled')).toBe('true');
    expect((sending as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByLabelText('Файли').getAttribute('aria-disabled')).toBe('true');
    const remove = screen.getByRole('button', { name: 'Прибрати файл «знімок.png»' });
    expect(remove.getAttribute('aria-disabled')).toBe('true');
    await user.click(remove);
    expect(screen.getByText(/знімок\.png \(/)).toBeTruthy();
    await user.click(sending);
    release();
    await screen.findByRole('heading', { level: 2, name: 'Нове' });
  });

  it('announces added files and names the chosen list with their number', async () => {
    const user = userEvent.setup();
    render(<SupportTab />);
    await user.click(await screen.findByRole('button', { name: 'Нове звернення' }));
    await user.upload(screen.getByLabelText('Файли'), png());
    expect(screen.getByText('Додано файлів: 1')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: 'Обрані файли (1)' })).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Обрані файли (1)' })).toBeTruthy();
  });

  it('has an h2 on the list, and the focus goes back to where the person came from', async () => {
    const user = userEvent.setup();
    render(<SupportTab />);
    expect(await screen.findByRole('heading', { level: 2, name: 'Ваші звернення' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /Екран не показує розклад/ }));
    await user.click(await screen.findByRole('button', { name: 'До списку звернень' }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: /Екран не показує розклад/ }),
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Нове звернення' }));
    await user.click(screen.getByRole('button', { name: 'Скасувати' }));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Нове звернення' })),
    );
  });

  it('names the view in the window title', async () => {
    const user = userEvent.setup();
    render(<SupportTab />);
    await screen.findByRole('heading', { level: 2, name: 'Ваші звернення' });
    await user.click(screen.getByRole('button', { name: 'Нове звернення' }));
    expect(document.title).toBe('Нове звернення — МедТабло');
  });
});

describe('a support session and a long list', () => {
  it('hides the forms when the cabinet is read in a support session', async () => {
    const real = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/api/support/tickets') return json(200, { items, canWrite: false });
        const res = await real(url, init);
        const body = (await res.json()) as object;
        return json(200, { ...body, canWrite: false });
      }),
    );
    const user = userEvent.setup();
    render(<SupportTab />);
    expect(await screen.findByText(/можна лише читати/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Нове звернення' })).toBeNull();
    await user.click(screen.getByRole('button', { name: /Екран не показує розклад/ }));
    expect(await screen.findByRole('list', { name: 'Повідомлення' })).toBeTruthy();
    expect(screen.queryByLabelText('Ваша відповідь')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Надіслати відповідь' })).toBeNull();
    expect(screen.getByText(/можна лише читати/)).toBeTruthy();
  });

  it('says that the list is cut when it reaches its limit', async () => {
    items = Array.from({ length: 200 }, (_, i) =>
      ticket({ id: `t${i}`, subject: `Звернення ${i}` }),
    );
    render(<SupportTab />);
    expect(await screen.findByText('Показано 200 найновіших звернень.')).toBeTruthy();
  });
});

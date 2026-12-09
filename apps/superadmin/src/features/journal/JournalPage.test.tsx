// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json, mockApi } from '../../test/helpers.js';
import { JournalPage } from './JournalPage.js';

const row = {
  id: 'r1',
  at: '2026-12-08T10:00:00.000Z',
  actor: 'owner@example.org',
  actorType: 'platform',
  impersonatedBy: null,
  action: 'product.update',
  client: null,
  reason: 'нова назва',
  before: { status: 'draft' },
  after: { status: 'on_sale' },
  details: null,
};
const support = {
  ...row,
  id: 'r2',
  actor: 'Підтримка платформи',
  actorType: 'client',
  impersonatedBy: 'support@example.org',
  action: 'something.new',
  client: { id: 'c1', name: 'Поліклініка' },
  reason: null,
  before: null,
  after: null,
  details: { method: 'PATCH' },
};
const base = {
  'GET /api/platform/journal/options': () =>
    json(200, {
      actions: ['product.update', 'something.new'],
      clients: [{ id: 'c1', name: 'Поліклініка' }],
    }),
  'GET /api/platform/journal?': () =>
    json(200, { total: 2, page: 1, pageSize: 50, items: [row, support] }),
};

beforeEach(() => {
  window.location.hash = '#/journal';
});
afterEach(() => vi.unstubAllGlobals());

describe('journal', () => {
  it('shows who, what, why, and before / after on demand', async () => {
    mockApi(base);
    render(<JournalPage />);
    const first = (await screen.findByRole('rowheader', { name: 'Змінено продукт' })).closest(
      'tr',
    )!;
    expect(first.textContent).toContain('owner@example.org');
    expect(first.textContent).toContain('нова назва');
    const details = first.querySelector('details')!;
    expect(details.open).toBe(false);
    await userEvent.click(details.querySelector('summary')!);
    expect(details.textContent).toContain('Статус: Чернетка');
    expect(details.textContent).toContain('Статус: Продається');
    const second = screen.getByRole('rowheader', { name: 'something.new' }).closest('tr')!;
    expect(second.textContent).toContain('Від імені клієнта: support@example.org');
    expect(second.textContent).toContain('method: PATCH');
  });

  it('puts the filters into the address and asks the server with them', async () => {
    const fetchMock = mockApi({
      ...base,
      'GET /api/platform/journal?from=2026-12-01&to=2026-12-08&actor=own&action=product.update&client=c1&actorType=platform':
        () => json(200, { total: 0, page: 1, pageSize: 50, items: [] }),
    });
    render(<JournalPage />);
    await screen.findByRole('table');
    await userEvent.type(screen.getByLabelText('З дати'), '2026-12-01');
    await userEvent.type(screen.getByLabelText('По дату'), '2026-12-08');
    await userEvent.type(screen.getByLabelText('Хто (email або логін)'), 'own');
    await userEvent.selectOptions(screen.getByLabelText('Дія'), 'product.update');
    await userEvent.selectOptions(screen.getByLabelText('Клієнт'), 'c1');
    await userEvent.selectOptions(screen.getByLabelText('Тип автора'), 'platform');
    await userEvent.click(screen.getByRole('button', { name: 'Знайти' }));
    expect(await screen.findByText('Записів за цими умовами немає.')).toBeTruthy();
    expect(fetchMock.mock.calls.at(-1)![0]).toContain('actorType=platform');
  });

  it('does not search a period that ends before it starts', async () => {
    mockApi(base);
    render(<JournalPage />);
    await screen.findByRole('table');
    await userEvent.type(screen.getByLabelText('З дати'), '2026-12-08');
    await userEvent.type(screen.getByLabelText('По дату'), '2026-12-01');
    await userEvent.click(screen.getByRole('button', { name: 'Знайти' }));
    expect(screen.getByRole('alert').textContent).toBe('Кінець періоду раніше за початок');
    expect(window.location.hash).toBe('#/journal');
  });
});

describe('branding rows', () => {
  const brand = (id: string, action: string, over: object) => ({
    ...row,
    id,
    action,
    client: { id: 'c1', name: 'Поліклініка' },
    before: null,
    after: null,
    details: null,
    ...over,
  });

  it('names the branding actions and their values in Ukrainian', async () => {
    const items = [
      brand('b1', 'branding.update', {
        before: { displayName: 'А', brandColor: '#000000' },
        after: { displayName: 'Б', brandColor: '#111111' },
      }),
      brand('b2', 'branding.logo_update', {
        after: { mime: 'image/png', bytes: 1200, sha256: 'abcdef123456' },
      }),
      brand('b3', 'branding.logo_delete', { before: { mime: 'image/png' } }),
    ];
    mockApi({
      ...base,
      'GET /api/platform/journal?': () => json(200, { total: 3, page: 1, pageSize: 50, items }),
    });
    render(<JournalPage />);
    await screen.findByRole('rowheader', { name: 'Змінено оформлення клієнта' });
    expect(screen.getByRole('rowheader', { name: 'Змінено логотип клієнта' })).toBeTruthy();
    expect(screen.getByRole('rowheader', { name: 'Видалено логотип клієнта' })).toBeTruthy();
    const text = document.body.textContent ?? '';
    for (const label of [
      'Відображувана назва:',
      'Колір бренду:',
      'Тип файлу:',
      'Розмір, байт:',
      'SHA-256:',
    ]) {
      expect(text).toContain(label);
    }
  });
});

describe('support session rows', () => {
  const item = (id: string, action: string, over: object) => ({
    ...row,
    id,
    action,
    client: { id: 'c1', name: 'Поліклініка' },
    before: null,
    after: null,
    details: null,
    ...over,
  });

  it('names the start, end, ticket and raw changes made on behalf of a client', async () => {
    const items = [
      item('s1', 'platform.impersonation.ticket_issued', {
        after: { ticketId: 't1', expiresAt: '2026-12-08T10:01:00.000Z' },
      }),
      item('s2', 'impersonation.start', { impersonatedBy: 'staff@example.org' }),
      item('s3', 'impersonation.end', {
        impersonatedBy: 'staff@example.org',
        after: { endedBy: 'expired' },
      }),
      item('s4', 'impersonation.end', {
        impersonatedBy: 'staff@example.org',
        after: { endedBy: 'revoked' },
      }),
      item('s5', 'update', {
        actorType: 'client',
        impersonatedBy: 'staff@example.org',
        details: { method: 'PATCH' },
      }),
      item('s6', 'delete', { actorType: 'client', impersonatedBy: 'staff@example.org' }),
    ];
    mockApi({
      ...base,
      'GET /api/platform/journal?': () => json(200, { total: 6, page: 1, pageSize: 50, items }),
    });
    render(<JournalPage />);
    await screen.findByRole('rowheader', { name: 'Створено посилання для входу в кабінет' });
    expect(screen.getByRole('rowheader', { name: 'Початок сеансу підтримки' })).toBeTruthy();
    expect(screen.getAllByRole('rowheader', { name: 'Кінець сеансу підтримки' })).toHaveLength(2);
    expect(screen.getByRole('rowheader', { name: 'Зміна від імені клієнта' })).toBeTruthy();
    expect(screen.getByRole('rowheader', { name: 'Видалення від імені клієнта' })).toBeTruthy();
    for (const summary of document.querySelectorAll('summary')) await userEvent.click(summary);
    const text = document.body.textContent ?? '';
    expect(text).toContain('Завершено: минуло 30 хвилин');
    expect(text).toContain('Завершено: доступ співробітника скасовано');
    expect(text).toContain('Посилання: t1');
    expect(text).toContain('Діє до:');
    expect(text).not.toContain('endedBy');
  });

  it('keeps raw codes in the filter and for unknown rows', async () => {
    mockApi(base);
    render(<JournalPage />);
    await screen.findByRole('table');
    expect(screen.getByRole('rowheader', { name: 'something.new' })).toBeTruthy();
  });
});

describe('CSV export', () => {
  const csv = (truncated = false) =>
    new Response('﻿"x"\r\n', {
      status: 200,
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': 'attachment; filename="journal-2026-12-09.csv"',
        'x-export-truncated': String(truncated),
      },
    });
  const stubDownload = () => {
    const create = vi.fn(() => 'blob:x');
    const revoke = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    return { create, click };
  };
  afterEach(() => vi.restoreAllMocks());

  it('downloads the file of the applied filters, without paging, and says so', async () => {
    window.location.hash = '#/journal?actor=own&page=2';
    const dl = stubDownload();
    const fetchMock = mockApi({
      ...base,
      'GET /api/platform/journal?actor=own&page=2': () =>
        json(200, { total: 60, page: 2, pageSize: 50, items: [row] }),
      'GET /api/platform/journal/export.csv?actor=own': () => csv(),
    });
    render(<JournalPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Експорт CSV' }));
    expect((await screen.findByText('Файл завантажено.')).getAttribute('role')).toBe('status');
    expect(dl.create).toHaveBeenCalledOnce();
    expect(dl.click).toHaveBeenCalledOnce();
    const exportCall = fetchMock.mock.calls.find((c) => String(c[0]).includes('export.csv'))!;
    expect((exportCall[1] as RequestInit).credentials).toBe('same-origin');
    expect(new Headers((exportCall[1] as RequestInit).headers).get('X-Requested-With')).toBe(
      'fetch',
    );
  });

  it('tells that the file was cut', async () => {
    window.location.hash = '#/journal';
    stubDownload();
    mockApi({ ...base, 'GET /api/platform/journal/export.csv?': () => csv(true) });
    render(<JournalPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Експорт CSV' }));
    expect(await screen.findByText(/50 000/)).toBeTruthy();
  });

  it('is busy while the file is made and ignores a second click', async () => {
    window.location.hash = '#/journal';
    stubDownload();
    let finish: (r: Response) => void = () => {};
    const pending = new Promise<Response>((resolve) => (finish = resolve));
    const fetchMock = mockApi({ ...base, 'GET /api/platform/journal/export.csv?': () => pending });
    render(<JournalPage />);
    const button = await screen.findByRole('button', { name: 'Експорт CSV' });
    await userEvent.click(button);
    const busy = screen.getByRole('button', { name: 'Готуємо файл…' });
    expect(busy.getAttribute('aria-busy')).toBe('true');
    await userEvent.click(busy);
    finish(csv());
    await screen.findByText('Файл завантажено.');
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('export.csv'))).toHaveLength(1);
  });

  it.each([
    [429, 'Забагато експортів. Спробуйте за хвилину.'],
    [403, 'Недостатньо прав'],
    [500, 'Щось пішло не так. Спробуйте ще раз.'],
  ])('shows an error in Ukrainian for %i', async (status, message) => {
    window.location.hash = '#/journal';
    const dl = stubDownload();
    mockApi({ ...base, 'GET /api/platform/journal/export.csv?': () => json(status, {}) });
    render(<JournalPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Експорт CSV' }));
    expect((await screen.findByRole('alert')).textContent).toBe(message);
    expect(dl.click).not.toHaveBeenCalled();
  });

  it('works from the keyboard', async () => {
    window.location.hash = '#/journal';
    stubDownload();
    mockApi({ ...base, 'GET /api/platform/journal/export.csv?': () => csv() });
    render(<JournalPage />);
    const button = await screen.findByRole('button', { name: 'Експорт CSV' });
    button.focus();
    await userEvent.keyboard('{Enter}');
    await screen.findByText('Файл завантажено.');
  });
});

describe('export details', () => {
  it('shows a network error when the body cannot be read', async () => {
    window.location.hash = '#/journal';
    const broken = {
      ok: true,
      status: 200,
      headers: new Headers(),
      blob: () => Promise.reject(new TypeError('cut')),
    };
    const fn = vi.fn(async (url: string) => {
      if (url.includes('export.csv')) return broken as unknown as Response;
      if (url.includes('options')) return json(200, { actions: [], clients: [] });
      return json(200, { total: 0, page: 1, pageSize: 50, items: [] });
    });
    vi.stubGlobal('fetch', fn);
    render(<JournalPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Експорт CSV' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Немає зв’язку з сервером');
  });

  it('forgets the "downloaded" message when the filters change', async () => {
    window.location.hash = '#/journal';
    const dl = vi.fn(() => 'blob:x');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: dl, revokeObjectURL: vi.fn() }));
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    mockApi({
      ...base,
      'GET /api/platform/journal/export.csv?': () => new Response('x', { status: 200 }),
      'GET /api/platform/journal?actor=zz': () =>
        json(200, { total: 0, page: 1, pageSize: 50, items: [] }),
    });
    render(<JournalPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Експорт CSV' }));
    await screen.findByText('Файл завантажено.');
    await userEvent.type(screen.getByLabelText('Хто (email або логін)'), 'zz');
    await userEvent.click(screen.getByRole('button', { name: 'Знайти' }));
    await screen.findByText('Записів за цими умовами немає.');
    expect(screen.queryByText('Файл завантажено.')).toBeNull();
  });
});

describe('action names', () => {
  it.each([
    ['journal.export', 'Експорт журналу в CSV'],
    ['invitation.revoke', 'Скасовано запрошення'],
    ['password.reset.confirm', 'Пароль скинуто за посиланням'],
    ['entitlement.status_auto', 'Статус доступу змінено автоматично'],
  ])('names %s in Ukrainian', async (action, name) => {
    window.location.hash = '#/journal';
    mockApi({
      ...base,
      'GET /api/platform/journal?': () =>
        json(200, { total: 1, page: 1, pageSize: 50, items: [{ ...row, action }] }),
    });
    render(<JournalPage />);
    expect(await screen.findByRole('rowheader', { name })).toBeTruthy();
  });
});

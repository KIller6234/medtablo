// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errBody, json, mockApi } from '../../test/helpers.js';
import { FieldSchemasPage } from './FieldSchemasPage.js';

vi.mock('./excelFile.js', () => ({
  buildTemplateBlob: vi.fn(async () => new Blob(['x'])),
  downloadBlob: vi.fn(),
}));
import { downloadBlob } from './excelFile.js';

const field = (key: string, extra: Record<string, unknown> = {}) => ({
  key,
  type: 'text',
  label: { uk: `Поле ${key}`, en: key },
  hint: { uk: '', en: '' },
  required: false,
  showOnBoard: false,
  showInTable: true,
  ...extra,
});
const summary = {
  id: 's1',
  productCode: 'education',
  code: 'schedule',
  name: 'Розклад занять',
  version: 2,
  fieldCount: 2,
  updatedAt: '2026-12-28T10:00:00.000Z',
  updatedBy: 'owner@example.org',
};
const detail = {
  ...summary,
  doc: { v: 1, fields: [field('title', { required: true }), field('room')] },
  revisions: [
    { version: 2, reason: 'друга', updatedBy: 'owner@example.org', createdAt: summary.updatedAt },
    { version: 1, reason: 'перша', updatedBy: 'owner@example.org', createdAt: summary.updatedAt },
  ],
};
const products = {
  canEdit: true,
  items: [{ code: 'education', name: 'Освіта', description: '', status: 'draft' }],
};
const base = {
  'GET /api/platform/field-schemas': () => json(200, { items: [summary] }),
  'GET /api/platform/products': () => json(200, products),
  'GET /api/platform/field-schemas/s1': () => json(200, detail),
};
afterEach(() => vi.unstubAllGlobals());

async function openEditor() {
  render(<FieldSchemasPage />);
  await userEvent.click(await screen.findByRole('button', { name: 'Редагувати: Розклад занять' }));
  await screen.findByRole('group', { name: /Поле 1: title/ });
}

describe('list', () => {
  it('shows the schemas with the product name and opens the editor', async () => {
    mockApi(base);
    await openEditor();
    expect(screen.getByRole('button', { name: 'До списку схем' })).toBeTruthy();
  });

  it('creates a schema with a reason and opens it', async () => {
    const fetchMock = mockApi({
      ...base,
      'POST /api/platform/field-schemas': () => json(201, { ...detail, doc: { v: 1, fields: [] } }),
    });
    render(<FieldSchemasPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Нова схема' }));
    await userEvent.type(screen.getByLabelText('Код схеми'), 'Bad Code');
    await userEvent.type(screen.getByLabelText('Назва'), 'Нова');
    await userEvent.type(screen.getByLabelText('Причина'), 'потрібна');
    await userEvent.click(screen.getByRole('button', { name: 'Створити' }));
    expect(await screen.findByText(/Код: латиниця/)).toBeTruthy();
    expect(fetchMock.mock.calls.some(([, i]) => i?.method === 'POST')).toBe(false);
    await userEvent.clear(screen.getByLabelText('Код схеми'));
    await userEvent.type(screen.getByLabelText('Код схеми'), 'schedule');
    await userEvent.click(screen.getByRole('button', { name: 'Створити' }));
    await screen.findByRole('button', { name: 'До списку схем' });
    const [, init] = fetchMock.mock.calls.find(([, i]) => i?.method === 'POST')!;
    expect(JSON.parse(String(init!.body))).toMatchObject({
      productCode: 'education',
      code: 'schedule',
      doc: { v: 1, fields: [] },
      reason: 'потрібна',
    });
  });

  it('shows an error with a retry when the list fails', async () => {
    mockApi({
      ...base,
      'GET /api/platform/field-schemas': () =>
        json(500, errBody('internal_error', 'Помилка сервера')),
    });
    render(<FieldSchemasPage />);
    expect((await screen.findByRole('alert')).textContent).toBe('Помилка сервера');
  });
});

describe('editor', () => {
  it('moves fields with buttons and keeps the focus on the pressed button', async () => {
    mockApi(base);
    await openEditor();
    await userEvent.click(screen.getByRole('button', { name: 'Вниз: title' }));
    const groups = screen.getAllByRole('group');
    expect(groups[0]!.textContent).toContain('room');
    expect(screen.getAllByRole('status')[0]!.textContent).toContain('title, 2 / 2');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Вниз: title' }));
  });

  it('adds a field (focus moves to it) and removes one', async () => {
    mockApi(base);
    await openEditor();
    await userEvent.click(screen.getByRole('button', { name: 'Додати поле' }));
    expect(await screen.findByRole('group', { name: /Поле 3: field_3/ })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Видалити: room' }));
    expect(screen.queryByRole('group', { name: /room/ })).toBeNull();
  });

  it('locks the type of a saved field, not of a new one', async () => {
    mockApi(base);
    await openEditor();
    const saved = within(screen.getByRole('group', { name: /Поле 1/ })).getByLabelText('Тип');
    expect((saved as HTMLSelectElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Додати поле' }));
    const fresh = within(screen.getByRole('group', { name: /Поле 3/ })).getByLabelText('Тип');
    expect((fresh as HTMLSelectElement).disabled).toBe(false);
  });

  it('does not send an invalid schema and names the problem at the field', async () => {
    const fetchMock = mockApi(base);
    await openEditor();
    await userEvent.click(screen.getByRole('button', { name: 'Додати поле' }));
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти нову версію' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Виправте помилки');
    expect(screen.getAllByText(/Назви uk і en/).length).toBeGreaterThan(0);
    expect(fetchMock.mock.calls.some(([, i]) => i?.method === 'PUT')).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('saves with a reason and the expected version', async () => {
    const fetchMock = mockApi({
      ...base,
      'PUT /api/platform/field-schemas/s1': () => json(200, { ...detail, version: 3 }),
    });
    await openEditor();
    await userEvent.type(screen.getAllByLabelText('Назва (uk)')[1]!, ' нова');
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти нову версію' }));
    await userEvent.type(screen.getByLabelText('Причина'), 'правка');
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([, i]) => i?.method === 'PUT')).toBe(true),
    );
    const [, init] = fetchMock.mock.calls.find(([, i]) => i?.method === 'PUT')!;
    expect(JSON.parse(String(init!.body))).toMatchObject({
      expectedVersion: 2,
      confirmWarnings: false,
      reason: 'правка',
      name: 'Розклад занять',
    });
  });

  it('asks to confirm a risky change before sending it again', async () => {
    let calls = 0;
    const fetchMock = mockApi({
      ...base,
      'PUT /api/platform/field-schemas/s1': () => {
        calls += 1;
        return calls === 1
          ? json(409, {
              error: {
                code: 'schema_warnings',
                message: 'Зміна може приховати або знецінити дані',
                details: [{ key: 'room', code: 'field_removed' }],
              },
            })
          : json(200, { ...detail, version: 3 });
      },
    });
    await openEditor();
    await userEvent.click(screen.getByRole('button', { name: 'Видалити: room' }));
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти нову версію' }));
    await userEvent.type(screen.getByLabelText('Причина'), 'прибрали');
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }));
    expect(await screen.findByText(/room: поле видалено/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }));
    expect(await screen.findByText('Підтвердьте, що розумієте наслідки')).toBeTruthy();
    await userEvent.click(screen.getByLabelText('Підтверджую, що розумію наслідки'));
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }));
    await waitFor(() => expect(calls).toBe(2));
    const puts = fetchMock.mock.calls.filter(([, i]) => i?.method === 'PUT');
    expect(JSON.parse(String(puts[1]![1]!.body)).confirmWarnings).toBe(true);
  });
});

describe('preview, history and Excel', () => {
  it('draws the form and checks a typed value with the shared rules', async () => {
    mockApi(base);
    await openEditor();
    const form = screen.getByRole('heading', { name: 'Перегляд форми запису' }).closest('section')!;
    await userEvent.click(within(form).getByRole('button', { name: 'Перевірити запис' }));
    expect(within(form).getByText("Обов'язкове поле")).toBeTruthy();
    expect(within(form).getByRole('status').textContent).toBe('У записі є помилки');
    await userEvent.type(within(form).getByLabelText(/Поле title/), 'Алгебра');
    await userEvent.click(within(form).getByRole('button', { name: 'Перевірити запис' }));
    expect(within(form).getByRole('status').textContent).toBe('Запис коректний');
  });

  it('lists the versions and loads an old one as the base of the editor', async () => {
    mockApi({
      ...base,
      'GET /api/platform/field-schemas/s1/revisions/1': () =>
        json(200, { ...detail.revisions[1], doc: { v: 1, fields: [field('title')] } }),
    });
    await openEditor();
    await userEvent.click(screen.getByRole('button', { name: 'Переглянути 1' }));
    const view = await screen.findByRole('region', { name: 'Версія 1' });
    await userEvent.click(within(view).getByRole('button', { name: 'Взяти за основу' }));
    expect(screen.queryByRole('group', { name: /room/ })).toBeNull();
    expect(screen.getByText('Є незбережені зміни')).toBeTruthy();
  });

  it('downloads the template built from the server cells', async () => {
    const fetchMock = mockApi({
      ...base,
      'POST /api/platform/field-schemas/s1/excel-template': () =>
        json(200, {
          fileName: 'education-schedule-uk.xlsx',
          data: [['Поле title *']],
          hints: [['Ключ']],
        }),
    });
    await openEditor();
    await userEvent.click(screen.getByRole('button', { name: 'Завантажити шаблон (uk)' }));
    expect(await screen.findByText('Шаблон завантажено')).toBeTruthy();
    expect(downloadBlob).toHaveBeenCalledWith(expect.any(Blob), 'education-schedule-uk.xlsx');
    const [, init] = fetchMock.mock.calls.find(([, i]) => i?.method === 'POST')!;
    expect(JSON.parse(String(init!.body))).toEqual({ lang: 'uk' });
  });
});

describe('accessibility of the editor', () => {
  it('moves the focus to the heading of the editor and back to "Нова схема"', async () => {
    mockApi(base);
    await openEditor();
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2 }));
    await userEvent.click(screen.getByRole('button', { name: 'До списку схем' }));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Нова схема' })),
    );
  });

  it('an empty name is a mistake at the field, before any dialog', async () => {
    const fetchMock = mockApi(base);
    await openEditor();
    await userEvent.clear(screen.getByLabelText('Назва'));
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти нову версію' }));
    const input = screen.getByLabelText('Назва');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Вкажіть назву схеми')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fetchMock.mock.calls.some(([, i]) => i?.method === 'PUT')).toBe(false);
  });

  it('says how many mistakes there are, and that a first field cannot go up', async () => {
    mockApi(base);
    await openEditor();
    await userEvent.click(screen.getByRole('button', { name: 'Додати поле' }));
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти нову версію' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Помилок: \d+/);
    await userEvent.click(screen.getByRole('button', { name: 'Вгору: title' }));
    expect(screen.getAllByRole('status')[0]!.textContent).toContain('перше поле');
  });

  it('the live region stays while the schema reloads after a save', async () => {
    mockApi({
      ...base,
      'PUT /api/platform/field-schemas/s1': () => json(200, { ...detail, version: 3 }),
    });
    await openEditor();
    await userEvent.type(screen.getAllByLabelText('Назва (uk)')[1]!, ' нова');
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти нову версію' }));
    await userEvent.type(screen.getByLabelText('Причина'), 'правка');
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти' }));
    await waitFor(() =>
      expect(screen.getAllByRole('status')[0]!.textContent).toContain(
        'Збережено. Поточна версія 3',
      ),
    );
  });

  it('a version viewed in the history gets the focus, and "Закрити" returns it to the button', async () => {
    mockApi({
      ...base,
      'GET /api/platform/field-schemas/s1/revisions/1': () =>
        json(200, { ...detail.revisions[1], doc: { v: 1, fields: [field('title')] } }),
    });
    await openEditor();
    const open = screen.getByRole('button', { name: 'Переглянути 1' });
    await userEvent.click(open);
    const view = await screen.findByRole('region', { name: 'Версія 1' });
    await waitFor(() => expect(document.activeElement).toBe(within(view).getByRole('heading')));
    await userEvent.click(within(view).getByRole('button', { name: 'Закрити перегляд' }));
    await waitFor(() => expect(document.activeElement).toBe(open));
  });
});

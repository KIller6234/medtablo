// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Doctor, DoctorImportPreview, ImportRow } from '@medtablo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errBody, json } from '../../test/helpers.js';
import { SchedulePanel } from './SchedulePanel.js';

// The Excel libraries are covered by the node tests next to the adapters; here the adapters are
// replaced so the component flow can be driven with plain data. `loaded` proves the lazy loading.
const lib = vi.hoisted(() => ({
  loaded: { read: false, write: false },
  read: vi.fn(),
  download: vi.fn(),
}));
vi.mock('./excel/readSheet.js', () => {
  lib.loaded.read = true;
  return { readScheduleFile: lib.read };
});
vi.mock('./excel/writeSheet.js', () => {
  lib.loaded.write = true;
  return {
    buildXlsxBlob: async () => new Blob(['x']),
    downloadBlob: lib.download,
    exportFileName: () => 'medtablo-schedule-2026-12-01.xlsx',
  };
});

const off5 = ['', '', '', '', ''];
const doc = (id: string, over: Partial<Doctor>): Doctor => ({
  id,
  floorId: 'f1',
  spec: 'Спец',
  name: 'Імя',
  cabinet: '',
  hours: off5,
  note: '',
  isOff: false,
  sortOrder: 0,
  ...over,
});
const ROW: ImportRow = {
  row: 2,
  spec: 'Терапевт',
  name: 'Новий Лікар',
  cabinet: '5',
  floor: null,
  hours: off5,
  note: '',
  isOff: null,
};
const summary = (over: Partial<DoctorImportPreview['summary']> = {}) => ({
  total: 1,
  add: 1,
  update: 0,
  unchanged: 0,
  remove: 0,
  errors: 0,
  warnings: 0,
  limitExceeded: false,
  ...over,
});
const preview = (over: Partial<DoctorImportPreview> = {}): DoctorImportPreview => ({
  previewToken: 'a'.repeat(64),
  summary: summary(),
  errors: [],
  warnings: [],
  issuesTruncated: false,
  removed: [],
  ...over,
});

type Body = { deleteMissing?: boolean; rows?: ImportRow[]; previewToken?: string } | undefined;
let calls: { method: string; url: string; body: Body }[];
let doctors: Doctor[];
let previewAnswer: (body: Body) => Response;
let commitAnswer: (body: Body) => Response;

beforeEach(() => {
  calls = [];
  lib.loaded.read = false;
  lib.loaded.write = false;
  lib.read.mockReset();
  lib.download.mockReset();
  lib.read.mockResolvedValue({
    ok: true,
    result: { rows: [ROW], errors: [], warnings: [], errorsTruncated: false },
  });
  doctors = [
    doc('d1', { spec: 'Хірург', name: 'Калинічев Станіслав', cabinet: '4' }),
    doc('d2', { name: '=cmd', spec: 'Терапевт' }),
  ];
  previewAnswer = () => json(200, preview());
  commitAnswer = () => json(200, { add: 1, update: 0, unchanged: 0, remove: 0 });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(init.body as string) : undefined;
      calls.push({ method, url, body });
      const path = url.split('?')[0];
      if (method === 'GET' && path === '/api/floors')
        return json(200, {
          items: [{ id: 'f1', number: 1, name: 'Перший', shelter: '', doctors: 0, screens: 0 }],
        });
      if (method === 'GET' && path === '/api/doctors') return json(200, { items: doctors });
      if (method === 'POST' && path === '/api/doctors/import/preview') return previewAnswer(body);
      if (method === 'POST' && path === '/api/doctors/import') return commitAnswer(body);
      throw new Error(`Unmocked request: ${method} ${url}`);
    }),
  );
});
// jsdom ignores `inert`; browsers do not: focus() on an element inside [inert] does nothing.
const realFocus = HTMLElement.prototype.focus;
beforeEach(() => {
  HTMLElement.prototype.focus = function focus(this: HTMLElement, o?: FocusOptions) {
    if (this.closest('[inert]')) return;
    realFocus.call(this, o);
  };
});
afterEach(() => {
  HTMLElement.prototype.focus = realFocus;
  vi.unstubAllGlobals();
});

const xlsx = (name = 'розклад.xlsx') => new File(['x'], name);
async function openImport(user = userEvent.setup()) {
  await screen.findByText('Калинічев Станіслав');
  await user.upload(screen.getByLabelText('Файл розкладу .xlsx') as HTMLInputElement, xlsx());
  return { user, dialog: await screen.findByRole('dialog') };
}
const statusText = () =>
  screen
    .queryAllByRole('status')
    .map((s) => s.textContent)
    .join(' ');
const importBtn = () => screen.getByRole('button', { name: 'Імпортувати' });

describe('toolbar', () => {
  it('editor sees import, export and copy; viewer only export and copy', async () => {
    const { unmount } = render(<SchedulePanel canEdit />);
    await screen.findByText('Калинічев Станіслав');
    expect(screen.getByRole('button', { name: 'Імпорт з Excel' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Експорт в Excel' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Копіювати для Excel' })).toBeTruthy();
    const input = screen.getByLabelText('Файл розкладу .xlsx');
    expect(input.getAttribute('accept')).toBe('.xlsx');
    unmount();
    render(<SchedulePanel canEdit={false} />);
    await screen.findByText('Калинічев Станіслав');
    expect(screen.queryByRole('button', { name: 'Імпорт з Excel' })).toBeNull();
    expect(screen.queryByLabelText('Файл розкладу .xlsx')).toBeNull();
    expect(screen.getByRole('button', { name: 'Експорт в Excel' })).toBeTruthy();
  });

  it('does not load the Excel chunks until they are needed', async () => {
    render(<SchedulePanel canEdit />);
    await screen.findByText('Калинічев Станіслав');
    expect(lib.loaded).toEqual({ read: false, write: false });
  });
});

describe('import dialog', () => {
  it('previews the counts, imports, closes, announces and reloads the table', async () => {
    previewAnswer = () =>
      json(
        200,
        preview({
          summary: summary({ add: 3, update: 2, unchanged: 5, warnings: 1 }),
          warnings: [
            {
              row: null,
              code: 'floor_defaulted',
              message: 'Нових лікарів без поверху: 3. Їх буде додано на поверх 1',
            },
          ],
        }),
      );
    render(<SchedulePanel canEdit />);
    const { user, dialog } = await openImport();
    expect(lib.loaded.read).toBe(true);
    expect(await within(dialog).findByRole('table')).toBeTruthy();
    const row = (label: string) => within(dialog).getByRole('row', { name: new RegExp(label) });
    expect(row('Буде додано').textContent).toContain('3');
    expect(row('Буде оновлено').textContent).toContain('2');
    expect(row('Без змін').textContent).toContain('5');
    expect(within(dialog).getByText(/без поверху: 3/)).toBeTruthy();
    expect(calls.filter((c) => c.url === '/api/doctors/import')).toHaveLength(0); // nothing written yet
    expect(calls.find((c) => c.url.endsWith('/preview'))!.body).toEqual({
      rows: [ROW],
      deleteMissing: false,
    });

    const before = calls.filter((c) => c.method === 'GET' && c.url === '/api/doctors').length;
    await user.click(importBtn());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.find((c) => c.url === '/api/doctors/import')!.body).toEqual({
      rows: [ROW],
      deleteMissing: false,
      previewToken: 'a'.repeat(64),
    });
    await waitFor(() =>
      expect(statusText()).toContain(
        'Імпорт завершено: додано 1, оновлено 0, без змін 0, видалено 0.',
      ),
    );
    expect(
      calls.filter((c) => c.method === 'GET' && c.url === '/api/doctors').length,
    ).toBeGreaterThan(before);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Імпорт з Excel' }));
  });

  it('blocking errors are listed with row numbers and disable the import button', async () => {
    previewAnswer = () =>
      json(
        200,
        preview({
          summary: summary({ add: 0, errors: 2 }),
          errors: [
            {
              row: 4,
              code: 'floor_unknown',
              message: 'Рядок 4: поверх 7 не існує: додайте його в розділі «Поверхи»',
            },
            {
              row: 9,
              code: 'hours_invalid',
              message: 'Рядок 9: Вт: години мають вигляд ГГ:ХХ–ГГ:ХХ, наприклад 08:00–14:00',
            },
          ],
        }),
      );
    render(<SchedulePanel canEdit />);
    const { dialog } = await openImport();
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toBe('Помилок: 2'); // only the short count is a live alert
    const list = within(dialog).getByRole('region', { name: /Помилки у файлі/ });
    expect(list.getAttribute('tabindex')).toBe('0'); // a scrollable region must be focusable
    expect(list.textContent).toContain('Рядок 4: поверх 7 не існує');
    expect(list.textContent).toContain('Рядок 9: Вт');
    const btn = importBtn();
    expect(btn.getAttribute('aria-disabled')).toBe('true');
    const why = 'Виправте помилок у файлі: 2, щоб імпортувати';
    expect(within(dialog).getByText(why).id).toBe(btn.getAttribute('aria-describedby'));
    await userEvent.click(btn);
    expect(calls.filter((c) => c.url === '/api/doctors/import')).toHaveLength(0);
  });

  it('client parse errors are shown without calling the server', async () => {
    lib.read.mockResolvedValue({
      ok: true,
      result: {
        rows: [],
        errors: [
          {
            row: 3,
            code: 'invalid_cell',
            message: 'Рядок 3: клітинка містить дату чи інше значення, не текст',
          },
        ],
        warnings: [],
        errorsTruncated: false,
      },
    });
    render(<SchedulePanel canEdit />);
    const { dialog } = await openImport();
    expect((await within(dialog).findByRole('alert')).textContent).toBe('Помилок: 1');
    expect(within(dialog).getByRole('region').textContent).toContain('Рядок 3');
    expect(calls.some((c) => c.url.includes('/import'))).toBe(false);
    expect(screen.queryByRole('button', { name: 'Імпортувати' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Вибрати інший файл' })).toBeTruthy();
  });

  it.each([
    ['wrong_extension', 'Підтримується лише файл .xlsx'],
    ['not_xlsx', 'Це не схоже на файл Excel'],
    ['file_too_large', 'Файл завеликий'],
    ['zip_unsafe', 'надто складну будову'],
    ['file_empty', 'Файл порожній'],
    ['unreadable', 'Не вдалося прочитати файл'],
  ])('file error %s is announced and the dialog stays usable', async (code, text) => {
    lib.read.mockResolvedValue({ ok: false, error: { code } });
    render(<SchedulePanel canEdit />);
    const { user, dialog } = await openImport();
    expect((await within(dialog).findByRole('alert')).textContent).toContain(text);
    expect(within(dialog).getByRole('button', { name: 'Вибрати інший файл' })).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Закрити' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Імпорт з Excel' }));
  });

  it('a server rejection of the preview is shown, nothing crashes', async () => {
    previewAnswer = () =>
      json(409, errBody('no_floors', 'Спочатку додайте поверх у розділі «Поверхи»'));
    render(<SchedulePanel canEdit />);
    const { dialog } = await openImport();
    expect((await within(dialog).findByRole('alert')).textContent).toContain(
      'Спочатку додайте поверх',
    );
  });

  it('Escape closes the dialog and returns the focus; Tab stays inside', async () => {
    render(<SchedulePanel canEdit />);
    const { user, dialog } = await openImport();
    await within(dialog).findByRole('table');
    for (let i = 0; i < 6; i++) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    await user.keyboard('{Shift>}{Tab}{/Shift}');
    expect(dialog.contains(document.activeElement)).toBe(true);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Імпорт з Excel' }));
  });

  it('a failed commit keeps the dialog and shows the server message', async () => {
    commitAnswer = () =>
      json(409, errBody('doctor_limit', 'Перевищено ліміт кількості лікарів закладу'));
    render(<SchedulePanel canEdit />);
    const { user, dialog } = await openImport();
    await within(dialog).findByRole('table');
    await user.click(importBtn());
    expect(
      await within(dialog).findByText('Перевищено ліміт кількості лікарів закладу'),
    ).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('a stale preview is re-checked and the user is told', async () => {
    let n = 0;
    previewAnswer = () => json(200, preview({ previewToken: String(n++).repeat(64) }));
    commitAnswer = () => json(409, errBody('import_stale', 'Розклад змінився, повторіть імпорт'));
    render(<SchedulePanel canEdit />);
    const { user, dialog } = await openImport();
    await within(dialog).findByRole('table');
    await user.click(importBtn());
    expect(await within(dialog).findByText(/Розклад змінився, поки ви переглядали/)).toBeTruthy();
    expect(calls.filter((c) => c.url.endsWith('/preview'))).toHaveLength(2);
  });

  it('Shift+Tab / Tab from the initial focus (the dialog container) stay inside the dialog', async () => {
    render(<SchedulePanel canEdit />);
    const { user, dialog } = await openImport();
    await within(dialog).findByRole('table');
    dialog.focus();
    expect(document.activeElement).toBe(dialog);
    await user.keyboard('{Shift>}{Tab}{/Shift}');
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(dialog);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Імпортувати' }));
    dialog.focus();
    await user.tab();
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(dialog);
  });

  it('the page behind the dialog is inert and becomes active again on close', async () => {
    render(<SchedulePanel canEdit />);
    const { user, dialog } = await openImport();
    await within(dialog).findByRole('table');
    const outer = screen.getByRole('button', { name: 'Експорт в Excel', hidden: true });
    expect(outer.closest('[inert]')).not.toBeNull();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Експорт в Excel' }).closest('[inert]')).toBeNull();
  });

  it('while writing it says "Імпортуємо…" (not "Перевіряємо"), and announces the ready preview', async () => {
    let release!: () => void;
    commitAnswer = () => json(200, { add: 1, update: 0, unchanged: 0, remove: 0 });
    render(<SchedulePanel canEdit />);
    const { user, dialog } = await openImport();
    await within(dialog).findByRole('table');
    await waitFor(() =>
      expect(
        within(dialog)
          .getAllByRole('status')
          .map((n) => n.textContent)
          .join(' '),
      ).toContain('Перевірено: буде додано 1, оновлено 0, без змін 0, видалено 0, помилок 0.'),
    );
    const gate = new Promise<void>((r) => (release = r));
    const original = commitAnswer;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/doctors/import') await gate;
        if (url === '/api/doctors/import') return original(undefined);
        return json(200, { items: doctors });
      }),
    );
    await user.click(importBtn());
    expect(await within(dialog).findByText('Імпортуємо…', { selector: 'p' })).toBeTruthy();
    expect(within(dialog).queryByText('Перевіряємо розклад…')).toBeNull();
    release();
  });

  it('"Вибрати інший файл" closes the dialog and opens the file picker', async () => {
    lib.read.mockResolvedValue({ ok: false, error: { code: 'not_xlsx' } });
    render(<SchedulePanel canEdit />);
    const { user, dialog } = await openImport();
    const input = screen.getByLabelText('Файл розкладу .xlsx') as HTMLInputElement;
    const click = vi.spyOn(input, 'click');
    await user.click(await within(dialog).findByRole('button', { name: 'Вибрати інший файл' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('"Вибрати інший файл": if the chooser is cancelled the focus is on "Імпорт з Excel"; a chosen file focuses the new dialog', async () => {
    lib.read.mockResolvedValue({ ok: false, error: { code: 'not_xlsx' } });
    render(<SchedulePanel canEdit />);
    const { user, dialog } = await openImport();
    await user.click(await within(dialog).findByRole('button', { name: 'Вибрати інший файл' }));
    // The user cancelled the chooser: no change event, no dialog.
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Імпорт з Excel' }));
    // Same flow, but a file is chosen: the new dialog takes the focus.
    await user.upload(screen.getByLabelText('Файл розкладу .xlsx') as HTMLInputElement, xlsx());
    const next = await screen.findByRole('dialog');
    await waitFor(() => expect(next.contains(document.activeElement)).toBe(true));
  });

  it('the result stays visible as a box with a close button', async () => {
    render(<SchedulePanel canEdit />);
    const { user, dialog } = await openImport();
    await within(dialog).findByRole('table');
    await user.click(importBtn());
    const close = await screen.findByRole('button', { name: 'Закрити повідомлення' });
    expect(close.parentElement!.textContent).toContain('Імпорт завершено: додано 1');
    await user.click(close);
    expect(screen.queryByRole('button', { name: 'Закрити повідомлення' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Імпорт з Excel' }));
    expect(statusText()).not.toContain('Імпорт завершено');
  });

  describe('delete missing', () => {
    const withNames = preview({
      summary: summary({ remove: 2 }),
      removed: [
        { id: 'x', name: 'Зайвий Один', spec: 'С' },
        { id: 'y', name: 'Зайвий Два', spec: 'С' },
      ],
      previewToken: 'b'.repeat(64),
    });
    beforeEach(() => {
      previewAnswer = (b) => json(200, b?.deleteMissing ? withNames : preview());
    });

    it('asks for confirmation with the names; cancel leaves it off', async () => {
      render(<SchedulePanel canEdit />);
      const { user, dialog } = await openImport();
      const box = (await within(dialog).findByRole('checkbox', {
        name: 'Видалити лікарів, яких немає у файлі',
      })) as HTMLInputElement;
      expect(box.checked).toBe(false);
      await user.click(box);
      const confirm = await screen.findByRole('alertdialog');
      expect(confirm.textContent).toContain('Зайвий Один');
      expect(confirm.textContent).toContain('Зайвий Два');
      expect(confirm.textContent).toContain('переклади');
      expect(
        within(confirm)
          .getAllByRole('listitem')
          .map((li) => li.textContent),
      ).toEqual(['Зайвий Один', 'Зайвий Два']);
      expect(within(confirm).getByText('Цю дію не можна скасувати.')).toBeTruthy();
      await user.click(within(confirm).getByRole('button', { name: 'Скасувати' }));
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(box.checked).toBe(false);
      expect(screen.getByRole('dialog')).toBeTruthy(); // Esc in the nested dialog did not close the outer one
    });

    it('confirming turns it on and the commit carries deleteMissing', async () => {
      render(<SchedulePanel canEdit />);
      const { user, dialog } = await openImport();
      await user.click(await within(dialog).findByRole('checkbox'));
      await user.click(
        within(await screen.findByRole('alertdialog')).getByRole('button', {
          name: 'Так, видалити',
        }),
      );
      const box = within(dialog).getByRole('checkbox') as HTMLInputElement;
      expect(box.checked).toBe(true);
      expect(within(dialog).getByText(/Буде видалено: 2/)).toBeTruthy();
      expect(
        within(dialog).getByText(/буде видалено разом з їхніми перекладами \(2\)/),
      ).toBeTruthy();
      await user.click(importBtn());
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(calls.find((c) => c.url === '/api/doctors/import')!.body).toMatchObject({
        deleteMissing: true,
        previewToken: 'b'.repeat(64),
      });
    });

    it('nothing to delete: no confirmation, no red button, just a calm note', async () => {
      previewAnswer = (b) =>
        json(200, preview({ previewToken: b?.deleteMissing ? 'c'.repeat(64) : 'a'.repeat(64) }));
      render(<SchedulePanel canEdit />);
      const { user, dialog } = await openImport();
      await user.click(await within(dialog).findByRole('checkbox'));
      await waitFor(() =>
        expect((within(dialog).getByRole('checkbox') as HTMLInputElement).checked).toBe(true),
      );
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Так, видалити' })).toBeNull();
      expect(within(dialog).getByText(/видаляти нікого/)).toBeTruthy();
    });

    it('a stale commit with a different number of deletions asks to confirm again', async () => {
      let stale = true;
      commitAnswer = () =>
        stale
          ? json(409, errBody('import_stale', 'Розклад змінився, повторіть імпорт'))
          : json(200, { add: 1, update: 0, unchanged: 0, remove: 3 });
      const three = preview({
        summary: summary({ remove: 3 }),
        removed: [
          { id: 'x', name: 'Зайвий Один', spec: 'С' },
          { id: 'y', name: 'Зайвий Два', spec: 'С' },
          { id: 'z', name: 'Зайвий Три', spec: 'С' },
        ],
        previewToken: 'd'.repeat(64),
      });
      let previews = 0;
      previewAnswer = (b) =>
        b?.deleteMissing && previews++ > 0
          ? json(200, three)
          : json(200, b?.deleteMissing ? withNames : preview());
      render(<SchedulePanel canEdit />);
      const { user, dialog } = await openImport();
      await user.click(await within(dialog).findByRole('checkbox'));
      await user.click(
        within(await screen.findByRole('alertdialog')).getByRole('button', {
          name: 'Так, видалити',
        }),
      );
      await user.click(importBtn());
      const again = await screen.findByRole('alertdialog');
      expect(again.textContent).toContain('Буде видалено лікарів: 3');
      stale = false;
      await user.click(within(again).getByRole('button', { name: 'Так, видалити' }));
      await user.click(importBtn());
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('cancelling the second confirmation switches deletion off', async () => {
      commitAnswer = () => json(409, errBody('import_stale', 'Розклад змінився, повторіть імпорт'));
      const three = preview({
        summary: summary({ remove: 3 }),
        removed: [{ id: 'x', name: 'Зайвий Один', spec: 'С' }],
        previewToken: 'd'.repeat(64),
      });
      let previews = 0;
      previewAnswer = (b) =>
        b?.deleteMissing && previews++ > 0
          ? json(200, three)
          : json(200, b?.deleteMissing ? withNames : preview());
      render(<SchedulePanel canEdit />);
      const { user, dialog } = await openImport();
      await user.click(await within(dialog).findByRole('checkbox'));
      await user.click(
        within(await screen.findByRole('alertdialog')).getByRole('button', {
          name: 'Так, видалити',
        }),
      );
      await user.click(importBtn());
      await user.click(
        within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Скасувати' }),
      );
      await waitFor(() =>
        expect((within(dialog).getByRole('checkbox') as HTMLInputElement).checked).toBe(false),
      );
      expect(calls.filter((c) => c.url === '/api/doctors/import')).toHaveLength(1);
    });

    it('Escape in the confirmation closes only the confirmation', async () => {
      render(<SchedulePanel canEdit />);
      const { user, dialog } = await openImport();
      await user.click(await within(dialog).findByRole('checkbox'));
      await screen.findByRole('alertdialog');
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(screen.getByRole('dialog')).toBeTruthy();
    });
  });
});

describe('empty schedule', () => {
  it('offers one import button (toolbar) and a hint on an empty schedule; none to a viewer', async () => {
    doctors = [];
    const { unmount } = render(<SchedulePanel canEdit />);
    await screen.findByText('Лікарів ще немає');
    expect(screen.getByText(/імпортуйте розклад з Excel/)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Імпорт з Excel' })).toHaveLength(1);
    unmount();
    render(<SchedulePanel canEdit={false} />);
    await screen.findByText('Лікарів ще немає');
    expect(screen.queryByRole('button', { name: 'Імпорт з Excel' })).toBeNull();
  });

  it('the three Excel buttons form a labelled group', async () => {
    render(<SchedulePanel canEdit />);
    await screen.findByText('Калинічев Станіслав');
    expect(screen.getByRole('group', { name: 'Excel' })).toBeTruthy();
  });
});

describe('export', () => {
  it('loads the writer only on click, reads ALL doctors and downloads the file', async () => {
    const user = userEvent.setup();
    render(<SchedulePanel canEdit />);
    await screen.findByText('Калинічев Станіслав');
    expect(lib.loaded.write).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Експорт в Excel' }));
    await waitFor(() => expect(lib.download).toHaveBeenCalledTimes(1));
    expect(lib.download.mock.calls[0]![1]).toBe('medtablo-schedule-2026-12-01.xlsx');
    await waitFor(() =>
      expect(statusText()).toContain('Файл збережено: medtablo-schedule-2026-12-01.xlsx'),
    );
    const unfiltered = calls.filter((c) => c.method === 'GET' && c.url === '/api/doctors');
    expect(unfiltered.length).toBeGreaterThan(1); // the table load and the export load
  });

  it('copies a TSV with formula-looking cells neutralised', async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup(); // installs its own clipboard stub: replace it afterwards
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: write },
      configurable: true,
    });
    render(<SchedulePanel canEdit />);
    await screen.findByText('Калинічев Станіслав');
    await user.click(screen.getByRole('button', { name: 'Копіювати для Excel' }));
    await waitFor(() => expect(write).toHaveBeenCalled());
    const text = write.mock.calls[0]![0] as string;
    expect(text.split('\n')[0]).toBe('Лікар\tПІБ\t№ каб.\tПоверх\tПн\tВт\tСр\tЧт\tПт\tПримітка');
    expect(text).toContain("'=cmd");
    await waitFor(() => expect(statusText()).toContain('Скопійовано рядків: 2'));
  });

  it('shows an alert when the clipboard is not available', async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
      configurable: true,
    });
    render(<SchedulePanel canEdit />);
    await screen.findByText('Калинічев Станіслав');
    await user.click(screen.getByRole('button', { name: 'Копіювати для Excel' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Не вдалося скопіювати');
  });

  it('says so when there is nothing to export', async () => {
    doctors = [];
    const user = userEvent.setup();
    render(<SchedulePanel canEdit />);
    await screen.findByText('Лікарів ще немає');
    await user.click(screen.getByRole('button', { name: 'Експорт в Excel' }));
    expect((await screen.findByRole('alert')).textContent).toContain('немає лікарів для експорту');
    expect(lib.download).not.toHaveBeenCalled();
  });
});

// @vitest-environment jsdom
import { buildLocaleFiles } from '@medtablo/shared';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { strToU8, zipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeZipText } from '../../lib/zip/archive.js';
import { errBody, json } from '../../test/helpers.js';
import { ImportDialog } from './ImportDialog.js';
import { LanguagesPanel } from './LanguagesPanel.js';
import { installApi, item } from './testApi.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const j = JSON.stringify;
const zipFile = (files: Record<string, string>, name = 'de.zip') =>
  new File([writeZipText(files) as BlobPart], name, { type: 'application/zip' });
const deZip = () =>
  zipFile({
    'locales/de/board.json': j({ doctor: 'Arzt', cab: 'Raum' }),
    'locales/de/language.json': j({ code: 'de', name: 'Deutsch' }),
  });

function setup(over: Parameters<typeof installApi>[0] = {}) {
  const api = installApi({
    list: [item('uk', 'Українська'), item('en', 'English'), item('pl', 'Polski')],
    strings: { pl: { doctor: 'Lekarz', name: 'Imię' } },
    ...over,
  });
  const onClose = vi.fn();
  const onDone = vi.fn();
  render(<ImportDialog onClose={onClose} onDone={onDone} />);
  const input = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;
  const commit = () => screen.getByRole('button', { name: /Імпортувати|Імпортуємо/ });
  return { api, onClose, onDone, input, commit, user: userEvent.setup() };
}

describe('ImportDialog', () => {
  it('is a labelled modal dialog; focus starts on the file input; Esc closes', async () => {
    const { input, onClose, user } = setup();
    const dlg = screen.getByRole('dialog', { name: 'Імпорт мови з архіву' });
    expect(dlg.getAttribute('aria-modal')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(input()));
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });

  it('reads a zip, shows the server preview, and commits it', async () => {
    const { api, input, commit, onDone, user } = setup();
    await user.upload(input(), deZip());
    expect(await screen.findByText(/Нова мова: de/)).toBeTruthy();
    expect(screen.getByText('Додається: 2')).toBeTruthy();
    expect(
      screen.getByText('Мову буде створено. Вона не потрапить на табло, доки ви її не позначите.'),
    ).toBeTruthy();
    // the server saw JSON text only, never a zip
    const call = api.calls.find((c) => c.url.endsWith('/preview'))!;
    expect(Object.keys((call.body as { files: object }).files).sort()).toEqual([
      'locales/de/board.json',
      'locales/de/language.json',
    ]);
    expect(commit().getAttribute('aria-disabled')).toBeNull();
    await user.click(commit());
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(onDone.mock.calls[0]![0]).toMatchObject({ code: 'de', created: true, added: 2 });
    expect(onDone.mock.calls[0]![1]).toBe('Deutsch');
    expect(api.calls.filter((c) => c.url.endsWith('/commit'))).toHaveLength(1);
  });

  it('merge is the default; replace asks for a confirmation with the exact count', async () => {
    const { api, input, commit, user } = setup();
    await user.upload(
      input(),
      zipFile(
        { 'pl/board.json': j({ doctor: 'Lekarz!' }), 'pl/language.json': j({ name: 'Polski' }) },
        'pl.zip',
      ),
    );
    await screen.findByText(/Мова: Polski \(pl\)/);
    expect(screen.getByRole('radio', { name: /Доповнити/ })).toHaveProperty('checked', true);
    expect(screen.getByText('Змінюється: 1')).toBeTruthy();
    await user.click(screen.getByRole('radio', { name: /Замінити/ }));
    expect(
      await screen.findByText('Рядків, які втратять переклад: 1. Це не можна скасувати.'),
    ).toBeTruthy();
    expect(commit().getAttribute('aria-disabled')).toBe('true');
    await user.click(commit());
    expect(api.calls.filter((c) => c.url.endsWith('/commit'))).toEqual([]);
    await user.click(screen.getByRole('checkbox', { name: /Розумію/ }));
    expect(commit().getAttribute('aria-disabled')).toBeNull();
    await user.click(commit());
    await waitFor(() => expect(api.calls.filter((c) => c.url.endsWith('/commit'))).toHaveLength(1));
    expect(api.calls.find((c) => c.url.endsWith('/commit'))!.body).toMatchObject({
      mode: 'replace',
    });
  });

  it('asks for a name when the archive has none, and keeps commit off until it is valid', async () => {
    const { input, commit, user } = setup();
    await user.upload(input(), zipFile({ 'de/board.json': j({ doctor: 'Arzt' }) }));
    const name = await screen.findByLabelText('Назва мови');
    expect(commit().getAttribute('aria-disabled')).toBe('true');
    await user.type(name, 'Deutsch');
    expect(commit().getAttribute('aria-disabled')).toBeNull();
  });

  it('lists content errors by file, key and reason and offers no commit', async () => {
    const { api, input, commit, user } = setup();
    await user.upload(
      input(),
      zipFile({
        'locales/de/board.json': j({ page: 'Seite {x}', doctor: 'a‮b' }),
        'locales/de/README.md': 'x',
      }),
    );
    const table = await screen.findByRole('table', { name: /Помилки: 2/ });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => r.textContent)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('page'),
        expect.stringContaining('Текст містить недопустимі керівні символи.'),
      ]),
    );
    expect(screen.getByRole('table', { name: /Пропущено/ })).toBeTruthy();
    expect(commit().getAttribute('aria-disabled')).toBe('true');
    await user.click(commit());
    expect(api.calls.filter((c) => c.url.endsWith('/commit'))).toEqual([]);
  });

  it.each([
    ['path traversal', { '../de/board.json': j({ doctor: 'A' }) }, /небезпечний шлях/i],
    [
      'wrong folder name',
      { 'pt-br/board.json': j({ doctor: 'A' }) },
      /Назва папки має дорівнювати коду/,
    ],
    ['not JSON', { 'de/board.json': 'not json' }, /не є коректним JSON/],
    ['two languages', { 'de/board.json': '{}', 'pl/board.json': '{}' }, /кілька мов/],
    ['base language', { 'uk/board.json': '{}' }, /Українська — вихідна мова/],
  ])('%s is caught in the browser, the server is not asked', async (_n, files, text) => {
    const { api, input, user } = setup();
    await user.upload(input(), zipFile(files));
    expect(await screen.findByText(text)).toBeTruthy();
    expect(api.calls).toEqual([]);
  });

  it.each([
    [
      'zip bomb',
      zipSync({ 'de/board.json': new Uint8Array(60 * 1024) }),
      /підозріло сильно стиснутий/,
    ],
    [
      'too many files',
      zipSync(
        Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`f${i}.json`, strToU8('{}')])),
      ),
      /забагато файлів/,
    ],
    ['a text file', strToU8('hello, this is not a zip file at all, really'), /не схожий на zip/],
    ['a huge file', new Uint8Array(600 * 1024), /завеликий/],
  ])('%s gets a friendly error, nothing is sent', async (_n, bytes, text) => {
    const { api, input, user } = setup();
    await user.upload(input(), new File([bytes as BlobPart], 'x.zip'));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(text);
    expect(api.calls).toEqual([]);
  });

  it('refuses invalid UTF-8 inside the archive', async () => {
    const { api, input, user } = setup();
    const bad = zipSync({ 'de/board.json': Uint8Array.from([0x7b, 0xff, 0xfe, 0x7d]) });
    await user.upload(input(), new File([bad as BlobPart], 'x.zip'));
    expect((await screen.findAllByText(/не є коректним JSON/)).length).toBe(1);
    expect(api.calls).toEqual([]);
  });

  it.each([
    [429, errBody('too_many_requests', 'x'), /Забагато запитів/],
    [409, errBody('write_conflict', 'x'), /іншим користувач|змінив інший/],
    [413, errBody('payload_too_large', 'x'), /завеликі/],
  ])('commit answered %s is a clear message, the dialog stays', async (status, body, text) => {
    const { api, input, commit, onDone, user } = setup();
    await user.upload(input(), deZip());
    await screen.findByText('Додається: 2');
    api.fail['POST /api/languages/import/commit'] = () => json(status, body);
    await user.click(commit());
    expect((await screen.findByRole('alert')).textContent).toMatch(text);
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('a network error on preview says so', async () => {
    const { api, input, user } = setup();
    api.fail['POST /api/languages/import/preview'] = () => {
      throw new TypeError('fetch failed');
    };
    await user.upload(input(), deZip());
    expect((await screen.findByRole('alert')).textContent).toMatch(/Немає зв’язку/);
  });

  it('shows the errors of a server-side refusal at commit', async () => {
    const { api, input, commit, user } = setup();
    await user.upload(input(), deZip());
    await screen.findByText('Додається: 2');
    api.fail['POST /api/languages/import/commit'] = () =>
      json(400, {
        error: {
          code: 'invalid_import',
          message: 'x',
          details: [{ file: 'locales/de/board.json', key: 'cab', reason: 'too_long' }],
        },
      });
    await user.click(commit());
    expect(await screen.findByRole('table', { name: /Помилки: 1/ })).toBeTruthy();
    expect(screen.getByText('Текст задовгий.')).toBeTruthy();
  });

  it('a folder exported by the app imports as "nothing changes"', async () => {
    const { input, commit, user } = setup();
    await user.upload(
      input(),
      zipFile(buildLocaleFiles('pl', 'Polski', { doctor: 'Lekarz', name: 'Imię' }), 'pl.zip'),
    );
    expect(await screen.findByText(/Нічого не зміниться/)).toBeTruthy();
    expect(screen.getByText('Змінюється: 0')).toBeTruthy();
    expect(commit()).toBeTruthy();
  });

  it('drag and drop takes the first file', async () => {
    const { api, user } = setup();
    void user;
    const zone = document.querySelector<HTMLElement>('[class*="drop"]')!;
    const file = deZip();
    const { fireEvent } = await import('@testing-library/react');
    fireEvent.drop(zone, { dataTransfer: { files: [file] } });
    expect(await screen.findByText(/Нова мова: de/)).toBeTruthy();
    expect(api.calls.some((c) => c.url.endsWith('/preview'))).toBe(true);
  });
});

describe('ImportDialog: re-preview, focus and the confirmed counts', () => {
  it('commit sends the counts of the preview; a changed result (409 import_changed) shows a fresh preview and asks again', async () => {
    const { api, input, commit, onDone, user } = setup();
    await user.upload(
      input(),
      zipFile(
        { 'pl/board.json': j({ doctor: 'Lekarz!' }), 'pl/language.json': j({ name: 'Polski' }) },
        'pl.zip',
      ),
    );
    await screen.findByText('Змінюється: 1');
    await user.click(screen.getByRole('radio', { name: /Замінити/ }));
    await screen.findByText(/Рядків, які втратять переклад: 1/);
    await user.click(screen.getByRole('checkbox', { name: /Розумію/ }));
    // somebody else changes the language between the preview and the commit
    api.strings.pl = { doctor: 'Lekarz', name: 'Imię', cab: 'Gabinet' };
    await user.click(commit());
    const sent = api.calls.find((c) => c.url.endsWith('/commit'))!.body as { expect: object };
    expect(sent.expect).toEqual({ added: 0, changed: 1, cleared: 1 });
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /Мова змінилася після перевірки/,
    );
    expect(await screen.findByText(/Рядків, які втратять переклад: 2/)).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
    // the confirmation was reset: a new look, a new tick
    expect(screen.getByRole('checkbox', { name: /Розумію/ })).toHaveProperty('checked', false);
    expect(commit().getAttribute('aria-disabled')).toBe('true');
    await user.click(screen.getByRole('checkbox', { name: /Розумію/ }));
    await user.click(commit());
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });

  it('the result takes the focus once; switching the mode keeps it on the radio, which stays enabled while checking', async () => {
    const { api, input, user } = setup();
    await user.upload(input(), deZip());
    await screen.findByText('Додається: 2');
    const result = document.querySelector<HTMLElement>('[class*="ioResult"]')!;
    await waitFor(() => expect(document.activeElement).toBe(result));
    const replace = screen.getByRole('radio', { name: /Замінити/ });
    let release!: () => void;
    api.gate['POST /api/languages/import/preview'] = new Promise<void>((r) => (release = r));
    await user.click(replace);
    expect(document.activeElement).toBe(replace);
    expect(screen.getByRole('radio', { name: /Доповнити/ })).toHaveProperty('disabled', false);
    release();
    await screen.findByText('Очищується: 0');
    expect(document.activeElement).toBe(replace);
  });

  it('a late answer of an older request does not overwrite the newer one (replace 3 cleared vs merge 0)', async () => {
    const { api, input, commit, user } = setup({
      list: [item('uk', 'Українська'), item('pl', 'Polski')],
      strings: { pl: { doctor: 'Lekarz', name: 'A', cab: 'B', day1: 'C' } },
    });
    await user.upload(input(), zipFile({ 'pl/board.json': j({ doctor: 'Lekarz' }) }, 'pl.zip'));
    await screen.findByText('Без змін: 1');
    let releaseOld!: () => void;
    api.gate['POST /api/languages/import/preview'] = new Promise<void>((r) => (releaseOld = r));
    await user.click(screen.getByRole('radio', { name: /Замінити/ })); // request 1 (cleared 3) waits
    delete api.gate['POST /api/languages/import/preview'];
    await user.click(screen.getByRole('radio', { name: /Доповнити/ })); // request 2 (cleared 0) answers at once
    await waitFor(() => expect(screen.queryByText(/Рядків, які втратять/)).toBeNull());
    releaseOld();
    await new Promise((r) => setTimeout(r, 40));
    // the dropped answer must not leave replace numbers under the merge radio: the commit says so
    expect(screen.getByRole('radio', { name: /Доповнити/ })).toHaveProperty('checked', true);
    await user.click(commit());
    await waitFor(() => expect(api.calls.some((c) => c.url.endsWith('/commit'))).toBe(true));
    const sent = api.calls.find((c) => c.url.endsWith('/commit'))!.body as {
      mode: string;
      expect: { cleared: number };
    };
    expect(sent.mode).toBe('merge');
    expect(sent.expect.cleared).toBe(0);
  });

  it('flipping the mode while a check runs sends exactly one more preview, with the last mode', async () => {
    const { api, input, user } = setup({
      list: [item('uk', 'Українська'), item('pl', 'Polski')],
      strings: { pl: { doctor: 'Lekarz', name: 'A' } },
    });
    let release!: () => void;
    api.gate['POST /api/languages/import/preview'] = new Promise<void>((r) => (release = r));
    await user.upload(input(), zipFile({ 'pl/board.json': j({ doctor: 'Lekarz' }) }, 'pl.zip'));
    const replace = await screen
      .findByRole('radio', { name: /Замінити/ }, { timeout: 100 })
      .catch(() => null);
    expect(replace).toBeNull(); // no result yet: still checking
    release();
    await screen.findByText('Без змін: 1');
    const previews = () => api.calls.filter((c) => c.url.endsWith('/preview'));
    expect(previews()).toHaveLength(1);
    api.gate['POST /api/languages/import/preview'] = new Promise<void>((r) => (release = r));
    await user.click(screen.getByRole('radio', { name: /Замінити/ })); // while "checking"
    expect(previews()).toHaveLength(2);
    expect((previews()[1]!.body as { mode: string }).mode).toBe('replace');
    release();
    await screen.findByText(/Рядків, які втратять переклад: 1/);
    expect(previews()).toHaveLength(2);
  });

  it('a long ignored list is shown cut with the total', async () => {
    const { input, user } = setup();
    const many = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`x${i}`, '1']));
    await user.upload(
      input(),
      zipFile({
        'de/board.json': j({ doctor: 'A', ...many }),
        'de/language.json': j({ name: 'D' }),
      }),
    );
    expect(
      await screen.findByRole('table', { name: /Пропущено \(не помилка\): 150/ }),
    ).toBeTruthy();
    expect(screen.getByText('І ще 100…')).toBeTruthy();
  });

  it('only a one-line summary is an alert, not the whole table', async () => {
    const { input, user } = setup();
    await user.upload(input(), zipFile({ 'de/board.json': j({ page: 'x', doctor: 'a\u202eb' }) }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/^Помилки: 2/);
    expect(within(alert).queryByRole('table')).toBeNull();
  });
});

describe('ImportDialog: Finder zips with binary junk', () => {
  it('AppleDouble and .DS_Store with non-UTF-8 bytes are ignored, the import is allowed', async () => {
    const { input, commit, user } = setup();
    const bin = Uint8Array.from([0xff, 0xfe, 0xc0, 0x80]);
    const z = zipSync({
      'locales/fx/board.json': strToU8(j({ doctor: 'Arzt', cab: 'Raum' })),
      'locales/fx/language.json': strToU8(j({ name: 'Fx' })),
      '__MACOSX/locales/fx/._board.json': bin,
      '.DS_Store': bin,
    });
    await user.upload(input(), new File([z as BlobPart], 'fx.zip'));
    expect(await screen.findByText('Нова мова: fx')).toBeTruthy();
    expect(screen.getByText('Додається: 2')).toBeTruthy();
    expect(screen.queryByText(/Помилки/)).toBeNull();
    expect(commit().getAttribute('aria-disabled')).toBeNull();
  });
});

describe('LanguagesPanel import and export buttons', () => {
  const panel = (admin: boolean) => {
    const api = installApi({
      list: [item('uk', 'Українська'), item('en', 'English'), item('de', 'Deutsch')],
      rotation: { langs: ['uk'], seconds: 15 },
    });
    render(<LanguagesPanel canManage={admin} />);
    return api;
  };

  it('editor and viewer see neither button', async () => {
    panel(false);
    await screen.findByText('Deutsch');
    expect(screen.queryByRole('button', { name: /Імпорт з архіву/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Експорт: мова/ })).toBeNull();
  });

  it('admin exports a language: GET export, one download of <code>.zip, announced', async () => {
    const api = panel(true);
    const created: Blob[] = [];
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: (b: Blob) => (created.push(b), 'blob:x'),
      revokeObjectURL: () => undefined,
    });
    const clicked: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push(this.download);
    });
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: 'Експорт: мова «Deutsch», архів .zip' }),
    );
    await waitFor(() => expect(clicked).toEqual(['de.zip']));
    expect(api.calls.some((c) => c.url === '/api/languages/de/export')).toBe(true);
    expect(created).toHaveLength(1);
    const { readZipEntries } = await import('../../lib/zip/archive.js');
    const { LOCALE_ZIP_LIMITS } = await import('./localeZip.js');
    const r = readZipEntries(new Uint8Array(await created[0]!.arrayBuffer()), LOCALE_ZIP_LIMITS);
    expect(r.ok && Object.keys(r.entries).sort()).toEqual([
      'locales/de/alert.json',
      'locales/de/board.json',
      'locales/de/language.json',
      'locales/de/system.json',
    ]);
    expect(await screen.findByText(/Архів de\.zip збережено/)).toBeTruthy();
  });

  it('an export error is announced, not thrown', async () => {
    const api = panel(true);
    api.fail['GET /api/languages/de/export'] = () => json(404, errBody('not_found', 'x'));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Експорт: мова «Deutsch»/ }));
    expect(await screen.findByText(/Не вдалося підготувати архів/)).toBeTruthy();
  });

  it('opens the import dialog and returns the focus to its button on close', async () => {
    panel(true);
    const user = userEvent.setup();
    const open = await screen.findByRole('button', { name: 'Імпорт з архіву' });
    await user.click(open);
    expect(screen.getByRole('dialog')).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(open);
  });

  it('after a successful import the list is reloaded and the result is announced', async () => {
    const api = panel(true);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Імпорт з архіву' }));
    await user.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, deZip());
    await screen.findByText('Додається: 2');
    await user.click(screen.getByRole('button', { name: 'Імпортувати' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByText(/Мову «Deutsch» імпортовано: додано 2/)).toBeTruthy();
    expect(
      api.calls.filter((c) => c.method === 'GET' && c.url === '/api/languages').length,
    ).toBeGreaterThanOrEqual(2);
  });
});

// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { STRING_KEYS } from '@medtablo/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errBody, json } from '../../test/helpers.js';
import { StringsEditor } from './StringsEditor.js';
import { installApi, ukKey, type Api } from './testApi.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup(over: Partial<Api> = {}, canEdit = true, code = 'de') {
  const api = installApi(over);
  const dirty = vi.fn();
  render(
    <div role="tabpanel" tabIndex={-1} aria-label="panel">
      <StringsEditor code={code} canEdit={canEdit} onDirty={dirty} />
    </div>,
  );
  return { api, dirty };
}

/** The input of a key (its accessible name is "<Ukrainian source> <key>"). */
const field = (key: string) =>
  document.querySelector<HTMLInputElement>(`input[data-key="${key}"]`)!;
const allFields = () => document.querySelectorAll('input[data-key]');
const save = () => screen.getByRole('button', { name: /^Зберегти/ });

/** The live region is filled on a later tick (so a repeated text is read again). */
const announced = (re: RegExp) =>
  waitFor(() =>
    expect(screen.getAllByRole('status').some((e) => re.test(e.textContent ?? ''))).toBe(true),
  );

describe('StringsEditor', () => {
  it('lists every key with the Ukrainian source (lang=uk) and an editable column (lang=<code>)', async () => {
    setup();
    await screen.findByRole('table');
    for (const key of STRING_KEYS) expect(field(key)).toBeTruthy();
    expect(allFields().length).toBe(STRING_KEYS.length);
    const doctor = field('doctor');
    expect(doctor.getAttribute('lang')).toBe('de');
    expect(doctor.getAttribute('dir')).toBe('auto');
    const src = document.querySelector(`[lang="uk"]`)!;
    expect(src.textContent).toBeTruthy();
    expect(screen.getByRole('table').querySelectorAll('th[scope="row"]').length).toBe(
      STRING_KEYS.length,
    );
  });

  it('shows hints: placeholders {n}/{p}, day names, locale', async () => {
    setup();
    await screen.findByRole('table');
    expect(field('page').getAttribute('aria-describedby')).toBeTruthy();
    expect(screen.getAllByText(/мають лишитися позначки: \{p\} \{n\}/).length).toBe(1);
    expect(screen.getAllByText(/мають лишитися позначки: \{n\}/).length).toBe(3);
    expect(screen.getAllByText('Коротко, до 12 символів: Mo, Di, Mi.').length).toBe(5);
    expect(screen.getByText(/наприклад de-DE/)).toBeTruthy();
    expect(field('day1').maxLength).toBe(24); // UTF-16 room for 12 code points
    expect(field('doctor').maxLength).toBe(1000);
  });

  it('shows the counter near the limit', async () => {
    setup();
    const user = userEvent.setup();
    await screen.findByRole('table');
    await user.type(field('day1'), 'Montag, Di');
    expect(screen.getByText('10 з 12')).toBeTruthy();
  });

  it('sends only the changed keys in one request and clears the drafts', async () => {
    const { api, dirty } = setup({ strings: { de: { doctor: 'Fach' } } });
    const user = userEvent.setup();
    await screen.findByRole('table');
    expect(field('doctor').value).toBe('Fach');
    expect(save().getAttribute('aria-disabled')).toBe('true');
    await user.type(field('name'), 'Name');
    await user.type(field('cab'), ' Zimmer ');
    expect(save().textContent).toBe('Зберегти (змін: 2)');
    await waitFor(() => expect(dirty).toHaveBeenLastCalledWith(2));
    await user.click(save());
    await waitFor(() =>
      expect(api.mutations()).toEqual([
        {
          method: 'PATCH',
          url: '/api/languages/de/strings',
          body: { strings: { name: 'Name', cab: 'Zimmer' } },
        },
      ]),
    );
    expect(await screen.findByText(/Збережено\. Змінено рядків: 2/)).toBeTruthy();
    expect(save().getAttribute('aria-disabled')).toBe('true');
    await waitFor(() => expect(dirty).toHaveBeenLastCalledWith(0));
    expect(field('name').value).toBe('Name');
  });

  it('Enter in a field saves (one form per tab)', async () => {
    const { api } = setup();
    const user = userEvent.setup();
    await screen.findByRole('table');
    await user.type(field('name'), 'Name{Enter}');
    await waitFor(() => expect(api.mutations()).toHaveLength(1));
  });

  it('Esc leaves the field for the tab panel', async () => {
    setup();
    const user = userEvent.setup();
    await screen.findByRole('table');
    field('name').focus();
    await user.keyboard('{Escape}');
    expect(document.activeElement).toBe(screen.getByRole('tabpanel'));
  });

  it('a draft typed back to the stored value is not a change', async () => {
    setup({ strings: { de: { doctor: 'Fach' } } });
    const user = userEvent.setup();
    await screen.findByRole('table');
    await user.type(field('doctor'), 'x');
    expect(save().textContent).toBe('Зберегти (змін: 1)');
    await user.type(field('doctor'), '{Backspace}');
    expect(save().textContent).toBe('Зберегти');
  });

  it('blank over a translation sends "" (removes it)', async () => {
    const { api } = setup({ strings: { de: { doctor: 'Fach' } } });
    const user = userEvent.setup();
    await screen.findByRole('table');
    await user.clear(field('doctor'));
    await user.click(save());
    await waitFor(() => expect(api.mutations()[0]?.body).toEqual({ strings: { doctor: '' } }));
  });

  describe('filters', () => {
    it('"only untranslated" hides translated keys; a row stays while it is typed into', async () => {
      setup({ strings: { de: { doctor: 'Fach', name: 'Name' } } });
      const user = userEvent.setup();
      await screen.findByRole('table');
      await user.click(screen.getByRole('checkbox', { name: 'Лише неперекладені' }));
      expect(field('doctor')).toBeNull();
      expect(field('name')).toBeNull();
      expect(allFields().length).toBe(STRING_KEYS.length - 2);
      await user.type(field('cab'), 'Z');
      expect(field('cab').value).toBe('Z'); // still there, focus kept
      expect(document.activeElement).toBe(field('cab'));
      expect(
        screen.getByText(
          `Не перекладено (у збереженому): ${STRING_KEYS.length - 2} з ${STRING_KEYS.length}`,
        ),
      ).toBeTruthy();
    });

    it('search matches the key, the source and the translation', async () => {
      setup({ strings: { de: { doctor: 'Fachrichtung' } } });
      const user = userEvent.setup();
      await screen.findByRole('table');
      const search = screen.getByRole('searchbox', { name: 'Пошук' });
      await user.type(search, 'fachricht');
      expect(allFields()).toHaveLength(1);
      await user.clear(search);
      await user.type(search, 'Укриття');
      expect(allFields().length).toBeGreaterThan(0);
      await user.clear(search);
      await user.type(search, 'zzzzzz');
      expect(screen.getByText('Нічого не знайдено за цими умовами.')).toBeTruthy();
    });

    it('announces the result count politely and shows a visible "not translated" chip', async () => {
      setup({ strings: { de: { doctor: 'Fach' } } });
      const user = userEvent.setup();
      await screen.findByRole('table');
      const live = screen.getByText(/^Показано рядків: \d+ з \d+$/);
      expect(live.getAttribute('role')).toBe('status');
      expect(live.textContent).toBe(
        `Показано рядків: ${STRING_KEYS.length} з ${STRING_KEYS.length}`,
      );
      expect(
        screen.getByText(
          `Не перекладено (у збереженому): ${STRING_KEYS.length - 1} з ${STRING_KEYS.length}`,
        ),
      ).toBeTruthy();
      await user.type(screen.getByRole('searchbox', { name: 'Пошук' }), 'fach');
      // Debounced: read once typing pauses, not per keystroke.
      expect(live.textContent).toBe(
        `Показано рядків: ${STRING_KEYS.length} з ${STRING_KEYS.length}`,
      );
      await waitFor(() =>
        expect(live.textContent).toBe(`Показано рядків: 1 з ${STRING_KEYS.length}`),
      );
      expect(screen.getByRole('searchbox').getAttribute('placeholder')).toBe(
        'Текст або назва рядка',
      );
    });
  });

  describe('validation', () => {
    it('refuses a bad placeholder and a too-long day name locally and focuses the first bad row', async () => {
      const { api } = setup();
      const user = userEvent.setup();
      await screen.findByRole('table');
      await user.type(field('page'), 'Seite {p}');
      await user.type(field('day1'), 'Montagabcdef');
      await user.type(field('locale'), 'not a locale');
      await user.click(save());
      expect(api.mutations()).toEqual([]);
      // first bad row in key order is locale (board group, first key)
      expect(document.activeElement).toBe(field('locale'));
      expect(field('locale').getAttribute('aria-invalid')).toBe('true');
      const msg = screen.getByText('Невірний код мови для дат, наприклад de-DE.');
      expect(field('locale').getAttribute('aria-describedby')).toContain(msg.id);
      expect(field('page').getAttribute('aria-describedby')).toContain(
        screen.getAllByText(/мають лишитися ті самі позначки/)[0]!.id,
      );
      expect(field('page').getAttribute('aria-invalid')).toBe('true');
      // fixing a row clears its error
      await user.clear(field('locale'));
      await user.type(field('locale'), 'de-DE');
      expect(field('locale').getAttribute('aria-invalid')).toBeNull();
      expect(
        (await screen.findAllByRole('status')).some((s) =>
          /Виправте рядки/.test(s.textContent ?? ''),
        ),
      ).toBe(true);
    });

    it('maps invalid_strings details from the server to the rows and focuses the first', async () => {
      const { api } = setup();
      const user = userEvent.setup();
      await screen.findByRole('table');
      api.fail['PATCH /api/languages/de/strings'] = () =>
        json(400, {
          error: {
            code: 'invalid_strings',
            message: 'x',
            details: [
              { key: 'name', reason: 'unsafe' },
              { key: 'day2', reason: 'too_long' },
            ],
          },
        });
      await user.type(field('doctor'), 'Fach');
      await user.type(field('name'), 'N');
      await user.type(field('day2'), 'Di');
      await user.click(save());
      await waitFor(() => expect(field('doctor').getAttribute('aria-invalid')).toBeNull());
      await waitFor(() => expect(field('name').getAttribute('aria-invalid')).toBe('true'));
      expect(field('day2').getAttribute('aria-invalid')).toBe('true');
      expect(screen.getByText('Текст містить недопустимі керівні символи.')).toBeTruthy();
      expect(screen.getByText('Задовго: не більше 12 символів.')).toBeTruthy();
      expect(document.activeElement).toBe(field('name'));
      expect(screen.getByRole('alert').textContent).toContain('Деякі рядки не пройшли перевірку');
      // drafts survive
      expect(field('doctor').value).toBe('Fach');
    });

    it('resets the filters when the first invalid row is hidden by them', async () => {
      const { api } = setup({ strings: { de: { doctor: 'Fach' } } });
      const user = userEvent.setup();
      await screen.findByRole('table');
      await user.type(field('name'), 'N');
      await user.click(screen.getByRole('checkbox', { name: 'Лише неперекладені' }));
      api.fail['PATCH /api/languages/de/strings'] = () =>
        json(400, {
          error: {
            code: 'invalid_strings',
            message: 'x',
            details: [{ key: 'doctor', reason: 'unsafe' }],
          },
        });
      await user.type(field('cab'), 'C');
      await user.click(save());
      await waitFor(() => expect(document.activeElement).toBe(field('doctor')));
      expect(
        (screen.getByRole('checkbox', { name: 'Лише неперекладені' }) as HTMLInputElement).checked,
      ).toBe(false);
    });
  });

  describe('error handling', () => {
    async function failWith(res: () => Response) {
      const ctx = setup();
      const user = userEvent.setup();
      await screen.findByRole('table');
      ctx.api.fail['PATCH /api/languages/de/strings'] = res;
      await user.type(field('name'), 'Name');
      await user.click(save());
      return { ...ctx, user };
    }

    it('409 write_conflict: message + reload button keeps the drafts', async () => {
      const { api, user } = await failWith(() => json(409, errBody('write_conflict', 'x')));
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain('Дані змінив інший користувач: оновіть і повторіть.');
      api.strings.de = { doctor: 'Neu von anderem' }; // the other user's change
      await user.click(within(alert).getByRole('button', { name: 'Оновити дані' }));
      await waitFor(() => expect(field('doctor').value).toBe('Neu von anderem'));
      expect(field('name').value).toBe('Name'); // my draft survived the reload
      expect(save().textContent).toBe('Зберегти (змін: 1)');
      expect(screen.queryByRole('alert')).toBeNull();
      expect(
        await screen.findByText(/Дані оновлено\. Ваші зміни лишилися в чернетці/),
      ).toBeTruthy();
      await user.click(save());
      await waitFor(() => expect(api.mutations().length).toBe(2));
    });

    it('429 shows Retry-After seconds and is not a logout', async () => {
      await failWith(
        () =>
          new Response(JSON.stringify(errBody('too_many_requests', 'x')), {
            status: 429,
            headers: { 'content-type': 'application/json', 'retry-after': '30' },
          }),
      );
      expect((await screen.findByRole('alert')).textContent).toContain(
        'Забагато запитів, повторіть через 30 с.',
      );
      expect(field('name').value).toBe('Name');
    });

    it('413 gives a friendly message', async () => {
      await failWith(() => json(413, errBody('payload_too_large', 'x')));
      expect((await screen.findByRole('alert')).textContent).toContain(
        'завеликі для одного запиту',
      );
    });

    it('a socket error (fetch rejects) keeps the drafts and says so', async () => {
      const ctx = setup();
      const user = userEvent.setup();
      await screen.findByRole('table');
      const real = globalThis.fetch;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init?: RequestInit) => {
          if (init?.method === 'PATCH') throw new TypeError('Failed to fetch');
          return real(url, init);
        }),
      );
      await user.type(field('name'), 'Name');
      await user.click(save());
      expect((await screen.findByRole('alert')).textContent).toContain('Зміни лишилися в чернетці');
      expect(field('name').value).toBe('Name');
      expect(ctx.api.mutations()).toEqual([]);
    });

    it('403 says the role cannot do it', async () => {
      await failWith(() => json(403, errBody('forbidden', 'x')));
      expect((await screen.findByRole('alert')).textContent).toContain('Недостатньо прав');
    });
  });

  it('read-only for a non-admin: text instead of inputs, a note, no save bar', async () => {
    setup({ strings: { de: { doctor: 'Fachrichtung' } } }, false);
    await screen.findByRole('table');
    expect(allFields()).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /^Зберегти/ })).toBeNull();
    expect(screen.getByText('Fachrichtung').getAttribute('lang')).toBe('de');
    expect(screen.getByRole('note').textContent).toContain('лише адміністратор');
    expect(screen.getAllByText('не перекладено').length).toBe(STRING_KEYS.length - 1);
  });

  it('a built-in language shows its defaults as the value and sends overrides only', async () => {
    const { api } = setup({}, true, 'en');
    const user = userEvent.setup();
    await screen.findByRole('table');
    expect(field('doctor').value).toBe('Doctor');
    await user.type(field('doctor'), 's');
    await user.click(save());
    await waitFor(() =>
      expect(api.mutations()[0]?.body).toEqual({ strings: { doctor: 'Doctors' } }),
    );
    expect(ukKey('doctor')).not.toBe('Doctor');
  });

  describe('return to files (P5.5)', () => {
    const revert = (key: string) =>
      document.querySelector<HTMLButtonElement>(`button[data-revert="${key}"]`);

    it('built-in: a row differing from the file is marked and can be returned to the file', async () => {
      const { api } = setup({ strings: { en: { doctor: 'Specialty' } } }, true, 'en');
      const user = userEvent.setup();
      await screen.findByRole('table');
      expect(screen.getAllByText('змінено відносно файлу')).toHaveLength(1);
      expect(revert('name')).toBeNull(); // equal to the file: nothing to return
      const btn = revert('doctor')!;
      expect(btn.getAttribute('aria-label')).toContain('Повернути до файлу');
      await user.click(btn);
      expect(document.activeElement).toBe(field('doctor')); // focus goes to the row's field
      await announced(/Рядок doctor буде повернено до файлу/);
      expect(field('doctor').value).toBe('');
      expect(screen.getByText(/З файлу: Doctor/)).toBeTruthy();
      await user.click(save());
      await waitFor(() => expect(api.mutations()[0]?.body).toEqual({ strings: { doctor: '' } }));
      await waitFor(() => expect(field('doctor').value).toBe('Doctor'));
      expect(screen.queryByText('змінено відносно файлу')).toBeNull();
    });

    it('an added language has no file: the row action is "Очистити" and there is no file mark', async () => {
      const { api } = setup({ strings: { de: { doctor: 'Fach' } } });
      const user = userEvent.setup();
      await screen.findByRole('table');
      expect(screen.queryByText('змінено відносно файлу')).toBeNull();
      expect(revert('name')).toBeNull();
      expect(revert('doctor')!.getAttribute('aria-label')).toContain('Очистити');
      await user.click(revert('doctor')!);
      await announced(/Переклад рядка doctor буде очищено/);
      await user.click(save());
      await waitFor(() => expect(api.mutations()[0]?.body).toEqual({ strings: { doctor: '' } }));
    });

    it('"Лише змінені" shows only the rows that differ from the file (built-in only)', async () => {
      setup({ strings: { en: { doctor: 'Specialty', name: 'Full name' } } }, true, 'en');
      const user = userEvent.setup();
      await screen.findByRole('table');
      await user.click(screen.getByRole('checkbox', { name: 'Лише змінені відносно файлу' }));
      expect(allFields().length).toBe(2);
      expect(field('doctor')).toBeTruthy();
    });

    it('no "Лише змінені" filter for an added language', async () => {
      setup();
      await screen.findByRole('table');
      expect(screen.queryByRole('checkbox', { name: /Лише змінені/ })).toBeNull();
    });

    it('the whole language: confirmation first, cancel changes nothing, confirm drafts every row', async () => {
      const { api } = setup(
        { strings: { en: { doctor: 'Specialty', name: 'Full name' } } },
        true,
        'en',
      );
      const user = userEvent.setup();
      await screen.findByRole('table');
      const open = screen.getByRole('button', { name: 'Повернути всю мову до файлів' });
      await user.click(open);
      const dlg = screen.getByRole('alertdialog');
      expect(within(dlg).getByRole('button', { name: 'Скасувати' })).toBe(document.activeElement);
      expect(dlg.textContent).toContain('2');
      await user.click(within(dlg).getByRole('button', { name: 'Скасувати' }));
      expect(save().textContent).toBe('Зберегти');
      expect(document.activeElement).toBe(open);
      await user.click(open);
      await user.click(
        within(screen.getByRole('alertdialog')).getByRole('button', {
          name: 'Повернути до файлів',
        }),
      );
      expect(document.activeElement).toBe(open);
      expect(save().textContent).toBe('Зберегти (змін: 2)');
      await announced(/Рядків повернуто до файлів: 2/);
      expect(api.mutations()).toEqual([]); // nothing is saved until "Зберегти"
      await user.click(save());
      await waitFor(() =>
        expect(api.mutations()[0]?.body).toEqual({ strings: { doctor: '', name: '' } }),
      );
    });

    it('the whole-language button is inert when nothing differs, and absent when read-only', async () => {
      setup({}, true, 'en');
      await screen.findByRole('table');
      expect(
        screen
          .getByRole('button', { name: 'Повернути всю мову до файлів' })
          .getAttribute('aria-disabled'),
      ).toBe('true');
      cleanup();
      setup({}, false, 'en');
      await screen.findByRole('table');
      expect(screen.queryByRole('button', { name: /до файлів|Очистити/ })).toBeNull();
    });

    it('an added language: the whole-language action is "Очистити всі переклади"', async () => {
      setup({ strings: { de: { doctor: 'Fach' } } });
      await screen.findByRole('table');
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Очистити всі переклади' }));
      await user.click(
        within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Очистити все' }),
      );
      await announced(/Рядків очищено: 1/);
    });
  });

  it('a failed load offers a retry', async () => {
    installApi({
      fail: { 'GET /api/languages/de/strings': () => json(500, errBody('x', 'збій')) },
    });
    render(<StringsEditor code="de" canEdit onDirty={vi.fn()} />);
    const alert = await screen.findByRole('alert');
    const user = userEvent.setup();
    await user.click(within(alert).getByRole('button', { name: 'Спробувати ще раз' }));
    expect(await screen.findByRole('table')).toBeTruthy();
  });

  it('labels: the Ukrainian text names the field, the key is secondary; group rows are rowgroup headers', async () => {
    setup();
    await screen.findByRole('table');
    const doctor = field('doctor');
    const ids = doctor.getAttribute('aria-labelledby')!.split(' ');
    expect(document.getElementById(ids[0]!)!.textContent).toBe(ukKey('doctor'));
    expect(document.getElementById(ids[1]!)!.textContent).toBe('doctor');
    expect(screen.getByRole('rowheader', { name: 'Розклад' }).getAttribute('scope')).toBe(
      'rowgroup',
    );
    const all = [...document.querySelectorAll('[id]')].map((e) => e.id);
    expect(new Set(all).size).toBe(all.length);
  });

  it('marks a changed row with an unsaved dot (with text for screen readers)', async () => {
    setup();
    const user = userEvent.setup();
    await screen.findByRole('table');
    expect(screen.queryByText('змінено, не збережено')).toBeNull();
    await user.type(field('name'), 'N');
    expect(screen.getAllByText('змінено, не збережено')).toHaveLength(1);
  });

  it('keeps keystrokes typed while the save was in flight (only what was sent is dropped)', async () => {
    let release!: () => void;
    const { api } = setup({ gate: {} });
    api.gate['PATCH /api/languages/de/strings'] = new Promise<void>((r) => (release = r));
    const user = userEvent.setup();
    await screen.findByRole('table');
    await user.type(field('name'), 'Name');
    await user.click(save());
    await waitFor(() => expect(api.mutations()).toHaveLength(1));
    await user.type(field('cab'), 'Zimmer'); // typed while the request is open
    await user.type(field('name'), '!'); // a sent field edited again
    release();
    expect(await screen.findByText(/Збережено\. Змінено рядків: 1/)).toBeTruthy();
    expect(field('cab').value).toBe('Zimmer');
    expect(field('name').value).toBe('Name!');
    expect(save().textContent).toBe('Зберегти (змін: 2)');
  });

  it('a 429 holds the save button back for Retry-After seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { api } = setup();
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await screen.findByRole('table');
      api.fail['PATCH /api/languages/de/strings'] = () =>
        new Response(JSON.stringify(errBody('too_many_requests', 'x')), {
          status: 429,
          headers: { 'content-type': 'application/json', 'retry-after': '5' },
        });
      await user.type(field('name'), 'Name');
      await user.click(save());
      await screen.findByRole('alert');
      expect(save().getAttribute('aria-disabled')).toBe('true');
      await user.click(save());
      expect(api.mutations()).toHaveLength(1);
      vi.advanceTimersByTime(5_000);
      await waitFor(() => expect(save().getAttribute('aria-disabled')).toBe('false'));
      await user.click(save());
      await waitFor(() => expect(api.mutations()).toHaveLength(2));
    } finally {
      vi.useRealTimers();
    }
  });

  it('after "Оновити дані" (409) the focus goes to the save button', async () => {
    const { api } = setup();
    const user = userEvent.setup();
    await screen.findByRole('table');
    api.fail['PATCH /api/languages/de/strings'] = () => json(409, errBody('write_conflict', 'x'));
    await user.type(field('name'), 'Name');
    await user.click(save());
    await user.click(await screen.findByRole('button', { name: 'Оновити дані' }));
    await waitFor(() => expect(document.activeElement).toBe(save()));
  });

  describe('built-in en: a blank field means the built-in text', () => {
    it('blank without an override is no change', async () => {
      const { api } = setup({}, true, 'en');
      const user = userEvent.setup();
      await screen.findByRole('table');
      await user.clear(field('doctor'));
      expect(save().textContent).toBe('Зберегти');
      await user.click(save());
      expect(api.mutations()).toEqual([]);
      expect(screen.getByText(/порожнє поле = вбудований текст/)).toBeTruthy();
    });

    it('blank over an override removes it (one change)', async () => {
      const { api } = setup({ strings: { en: { doctor: 'Physician' } } }, true, 'en');
      const user = userEvent.setup();
      await screen.findByRole('table');
      expect(field('doctor').value).toBe('Physician');
      await user.clear(field('doctor'));
      expect(save().textContent).toBe('Зберегти (змін: 1)');
      await user.click(save());
      await waitFor(() => expect(api.mutations()[0]?.body).toEqual({ strings: { doctor: '' } }));
    });

    it('typing the built-in text back over an override counts as one change', async () => {
      setup({ strings: { en: { doctor: 'Physician' } } }, true, 'en');
      const user = userEvent.setup();
      await screen.findByRole('table');
      await user.clear(field('doctor'));
      await user.type(field('doctor'), 'Doctor');
      expect(save().textContent).toBe('Зберегти (змін: 1)');
    });
  });
});

// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DoctorRow, TranslationsView } from '../../api/languages.js';
import { errBody, json } from '../../test/helpers.js';
import { DoctorsEditor, PAGE_SIZE, type DoctorToolbarApi } from './DoctorsEditor.js';
import { doctorRow, installApi, type Api } from './testApi.js';
import { useState } from 'react';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const DOCS: DoctorRow[] = [
  doctorRow(
    'd1',
    1,
    { spec: 'Терапевт', name: 'Іваненко Марія', note: 'Перерва 12:00' },
    { spec: 'Therapist' },
  ),
  doctorRow('d2', 1, { spec: 'Хірург', name: 'Згурський Юрій' }),
  doctorRow(
    'd3',
    2,
    { spec: 'Окуліст', name: 'Щербина Олександр' },
    { spec: 'Eye', name: 'Shcherbyna' },
  ),
  doctorRow('d4', null, { spec: 'Лор', name: 'Калиничев Ігор' }),
];

/** Mirrors the editor host: it keeps the loaded view and replaces it after a save. */
function Host(props: {
  api: Api;
  canEdit?: boolean;
  onDirty?: (n: number) => void;
  toolbarExtras?: (api: DoctorToolbarApi) => React.ReactNode;
  reload?: () => Promise<boolean>;
}) {
  const [view, setView] = useState<TranslationsView>({
    doctors: props.api.doctors,
    floors: [],
    organization: { base: { name: '', subtitle: '' }, own: {} },
  });
  return (
    <DoctorsEditor
      code="de"
      canEdit={props.canEdit ?? true}
      view={view}
      setView={setView}
      reload={props.reload ?? (async () => true)}
      onDirty={props.onDirty ?? (() => undefined)}
      {...(props.toolbarExtras ? { toolbarExtras: props.toolbarExtras } : {})}
    />
  );
}

function setup(docs: DoctorRow[] = DOCS, extra: Partial<Parameters<typeof Host>[0]> = {}) {
  const api = installApi({ doctors: docs.map((d) => ({ ...d, own: { ...d.own } })) });
  render(<Host api={api} {...extra} />);
  return api;
}

/** Input of a doctor field: name is "<field label> <Ukrainian name>". */
const input = (field: string, doctor: string) =>
  screen.getByRole('textbox', { name: new RegExp(`^${field} ${doctor}`) }) as HTMLInputElement;
const save = () => screen.getByRole('button', { name: /^Зберегти/ });

describe('DoctorsEditor', () => {
  it('shows the Ukrainian source (lang=uk) beside inputs labelled by field and doctor', () => {
    setup();
    expect(input('Спеціальність', 'Іваненко').value).toBe('Therapist');
    expect(input('ПІБ', 'Іваненко').value).toBe('');
    expect(input('Примітка', 'Іваненко').lang).toBe('de');
    const src = screen.getAllByText('Іваненко Марія')[0]!;
    expect(src.getAttribute('lang')).toBe('uk');
    // a doctor without a note has no note input (nothing to translate)
    expect(screen.queryByRole('textbox', { name: /^Примітка Згурський/ })).toBeNull();
    expect(screen.getByRole('table', { name: 'Переклади лікарів, мова de' })).toBeTruthy();
  });

  it('sends only the changed fields of the changed rows, once, then clears the drafts', async () => {
    const api = setup();
    const dirty = vi.fn();
    cleanup();
    render(<Host api={api} onDirty={dirty} />);
    const user = userEvent.setup();
    await user.type(input('ПІБ', 'Іваненко'), 'Ivanenko Mariia');
    await user.type(input('Спеціальність', 'Згурський'), 'Surgeon');
    await user.type(input('Спеціальність', 'Іваненко'), 's'); // Therapist -> Therapists
    await user.type(input('Спеціальність', 'Іваненко'), '{Backspace}'); // back: no change
    expect(save().textContent).toBe('Зберегти (змін: 2)');
    await waitFor(() => expect(dirty).toHaveBeenLastCalledWith(2));
    await user.click(save());
    await waitFor(() =>
      expect(api.mutations()).toEqual([
        {
          method: 'PATCH',
          url: '/api/languages/de/translations',
          body: {
            doctors: [
              { id: 'd1', name: 'Ivanenko Mariia' },
              { id: 'd2', spec: 'Surgeon' },
            ],
          },
        },
      ]),
    );
    expect(await screen.findByText(/Збережено\. Змінено лікарів: 2/)).toBeTruthy();
    expect(save().getAttribute('aria-disabled')).toBe('true');
    expect(input('ПІБ', 'Іваненко').value).toBe('Ivanenko Mariia');
  });

  it('blank over an existing translation deletes it', async () => {
    const api = setup();
    const user = userEvent.setup();
    await user.clear(input('Спеціальність', 'Іваненко'));
    await user.click(save());
    await waitFor(() =>
      expect(api.mutations()[0]?.body).toEqual({ doctors: [{ id: 'd1', spec: '' }] }),
    );
  });

  describe('filters', () => {
    it('by floor, including doctors without a floor', async () => {
      setup();
      const user = userEvent.setup();
      const select = screen.getByLabelText('Поверх');
      await user.selectOptions(select, 'Поверх 2');
      expect(screen.getAllByRole('row')).toHaveLength(2); // header + 1
      expect(input('ПІБ', 'Щербина')).toBeTruthy();
      await user.selectOptions(select, 'Без поверху');
      expect(input('ПІБ', 'Калиничев')).toBeTruthy();
      expect(screen.queryByRole('textbox', { name: /Щербина/ })).toBeNull();
    });

    it('"only untranslated" keeps rows with a missing field; a typed row stays', async () => {
      setup();
      const user = userEvent.setup();
      await user.click(screen.getByRole('checkbox', { name: 'Лише неперекладені' }));
      // d3 has spec and name translated and no note field: fully translated -> hidden
      expect(screen.queryByRole('textbox', { name: /Щербина/ })).toBeNull();
      expect(screen.getAllByRole('row').length).toBe(1 + 3);
      await user.type(input('ПІБ', 'Згурський'), 'Z');
      expect(input('ПІБ', 'Згурський').value).toBe('Z');
      expect(document.activeElement).toBe(input('ПІБ', 'Згурський'));
      await waitFor(() =>
        expect(screen.getAllByText('Показано 3 з 3 (усього лікарів: 4)')).toHaveLength(2),
      ); // visible now, the live region after the pause
      expect(screen.getByText('Не перекладено (у збереженому): 3 з 4')).toBeTruthy();
    });

    it('search matches Ukrainian and translated text', async () => {
      setup();
      const user = userEvent.setup();
      const search = screen.getByRole('searchbox', { name: 'Пошук' });
      await user.type(search, 'shcher');
      expect(screen.getAllByRole('row')).toHaveLength(2);
      await user.clear(search);
      await user.type(search, 'хірург');
      expect(screen.getAllByRole('row')).toHaveLength(2);
      await user.clear(search);
      await user.type(search, 'нічого такого');
      expect(screen.getByText('Нічого не знайдено за цими умовами.')).toBeTruthy();
    });
  });

  describe('pages of 100', () => {
    const many = Array.from({ length: 250 }, (_, i) =>
      doctorRow(`m${i}`, 1, { spec: `Спец ${i}`, name: `Лікар ${String(i).padStart(3, '0')}` }),
    );

    it('draws 100 rows, then 100 more on request and moves the focus to the first new row', async () => {
      setup(many);
      const user = userEvent.setup();
      expect(PAGE_SIZE).toBe(100);
      expect(screen.getAllByRole('row')).toHaveLength(1 + 100);
      expect(screen.getAllByText(/Показано 100 з 250/).length).toBeGreaterThan(0);
      await user.click(screen.getByRole('button', { name: 'Показати ще 100' }));
      expect(screen.getAllByRole('row')).toHaveLength(1 + 200);
      expect(document.activeElement).toBe(input('Спеціальність', 'Лікар 100'));
      await user.click(screen.getByRole('button', { name: 'Показати ще 50' }));
      expect(screen.getAllByRole('row')).toHaveLength(1 + 250);
      expect(screen.queryByRole('button', { name: /Показати ще/ })).toBeNull();
    });

    it('drafts of rows on later pages count and are sent', async () => {
      const api = setup(many);
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Показати ще 100' }));
      await user.type(input('Спеціальність', 'Лікар 150'), 'X');
      await user.click(save());
      await waitFor(() =>
        expect(api.mutations()[0]?.body).toEqual({ doctors: [{ id: 'm150', spec: 'X' }] }),
      );
    });

    it('a filter change goes back to the first page', async () => {
      setup(many);
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Показати ще 100' }));
      await user.click(screen.getByRole('checkbox', { name: 'Лише неперекладені' }));
      expect(screen.getAllByRole('row')).toHaveLength(1 + 100);
    });

    it('an invalid row beyond the first page is revealed and focused on save', async () => {
      const api = setup(many);
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Показати ще 100' }));
      await user.click(input('Спеціальність', 'Лікар 150'));
      await user.paste('a\u202Eb');
      // Back to the first page (a filter change): the bad row is out of sight.
      await user.click(screen.getByRole('checkbox', { name: 'Лише неперекладені' }));
      await user.click(screen.getByRole('checkbox', { name: 'Лише неперекладені' }));
      expect(screen.getAllByRole('row')).toHaveLength(1 + 100);
      await user.click(save());
      await waitFor(() => expect(document.activeElement).toBe(input('Спеціальність', 'Лікар 150')));
      expect(api.mutations()).toEqual([]);
      expect(screen.getAllByRole('row')).toHaveLength(1 + 151); // revealed up to the bad row
    });
  });

  describe('validation', () => {
    it('refuses a too long text and an unsafe character, focuses the first bad field and keeps drafts', async () => {
      const api = setup();
      const user = userEvent.setup();
      const bad = input('Примітка', 'Іваненко');
      await user.click(bad);
      await user.paste('a‮b');
      await user.type(input('ПІБ', 'Згурський'), 'ok');
      await user.click(save());
      expect(api.mutations()).toEqual([]);
      expect(document.activeElement).toBe(bad);
      expect(bad.getAttribute('aria-invalid')).toBe('true');
      const msg = screen.getByText('Текст містить недопустимі керівні символи.');
      expect(bad.getAttribute('aria-describedby')).toContain(msg.id);
      expect(input('ПІБ', 'Згурський').value).toBe('ok');
      await user.type(bad, '!');
      expect(bad.getAttribute('aria-invalid')).toBeNull();
    });
  });

  describe('errors', () => {
    it('409 write_conflict: reload keeps what the user typed', async () => {
      const api = setup();
      const reload = vi.fn(async () => true);
      cleanup();
      render(<Host api={api} reload={reload} />);
      const user = userEvent.setup();
      api.fail['PATCH /api/languages/de/translations'] = () =>
        json(409, errBody('write_conflict', 'x'));
      await user.type(input('ПІБ', 'Іваненко'), 'Ivanenko');
      await user.click(save());
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain('оновіть і повторіть');
      await user.click(within(alert).getByRole('button', { name: 'Оновити дані' }));
      await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
      expect(input('ПІБ', 'Іваненко').value).toBe('Ivanenko');
      expect(await screen.findByText(/Дані оновлено/)).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('413, then 429 keep the drafts; after a 429 the save waits', async () => {
      const api = setup();
      const user = userEvent.setup();
      await user.type(input('ПІБ', 'Іваненко'), 'Ivanenko');
      const key = 'PATCH /api/languages/de/translations';
      api.fail[key] = () => json(413, errBody('payload_too_large', 'x'));
      await user.click(save());
      expect((await screen.findByRole('alert')).textContent).toContain(
        'завеликі для одного запиту',
      );
      api.fail[key] = () =>
        new Response(JSON.stringify(errBody('too_many_requests', 'x')), {
          status: 429,
          headers: { 'content-type': 'application/json', 'retry-after': '12' },
        });
      await user.click(save());
      await waitFor(() =>
        expect(screen.getByRole('alert').textContent).toContain('повторіть через 12 с'),
      );
      expect(save().getAttribute('aria-disabled')).toBe('true');
      expect(input('ПІБ', 'Іваненко').value).toBe('Ivanenko');
    });
  });

  it('read-only: no inputs, no save bar, a note', () => {
    setup(DOCS, { canEdit: false });
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /^Зберегти/ })).toBeNull();
    expect(screen.getByRole('note').textContent).toContain('лише для перегляду');
    expect(screen.getByText('Therapist').getAttribute('lang')).toBe('de');
  });

  describe('seam for 4.4 (toolbarExtras / fillDrafts)', () => {
    it('renders the slot and lets it fill empty drafts; nothing is saved until Save', async () => {
      const api = setup(DOCS, {
        toolbarExtras: ({ fillDrafts, rows, canEdit, code }) => (
          <button
            type="button"
            disabled={!canEdit}
            onClick={() => {
              const patch = Object.fromEntries(rows.map((r) => [r.id, { name: `T-${r.id}` }]));
              const r = fillDrafts(patch);
              document.body.setAttribute('data-fill', `${code}:${r.filled}/${r.skipped}`);
            }}
          >
            Транслітерувати всіх
          </button>
        ),
      });
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Транслітерувати всіх' }));
      // d3 already has a name translation: skipped; the other three are filled
      expect(document.body.getAttribute('data-fill')).toBe('de:3/1');
      expect(api.mutations()).toEqual([]);
      expect(input('ПІБ', 'Іваненко').value).toBe('T-d1');
      expect(input('ПІБ', 'Щербина').value).toBe('Shcherbyna');
      expect(save().textContent).toBe('Зберегти (змін: 3)');
      await user.click(save());
      await waitFor(() =>
        expect(api.mutations()[0]?.body).toEqual({
          doctors: [
            { id: 'd1', name: 'T-d1' },
            { id: 'd2', name: 'T-d2' },
            { id: 'd4', name: 'T-d4' },
          ],
        }),
      );
    });

    it('the slot is empty (and hidden) by default', () => {
      setup();
      expect(document.querySelector('[data-slot="doctors-toolbar"]')?.childElementCount).toBe(0);
    });
  });

  it('has no duplicate ids (labels, sources and inputs per row and field)', () => {
    setup();
    const ids = [...document.querySelectorAll('[id]')].map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const el of document.querySelectorAll('[aria-labelledby],[aria-describedby]')) {
      for (const attr of ['aria-labelledby', 'aria-describedby']) {
        for (const ref of (el.getAttribute(attr) ?? '').split(' ').filter(Boolean))
          expect(document.getElementById(ref), `${attr}=${ref}`).not.toBeNull();
      }
    }
    for (const label of document.querySelectorAll('label[for]'))
      expect(['INPUT', 'SELECT']).toContain(
        document.getElementById(label.getAttribute('for')!)?.tagName,
      );
  });

  it('the row header is the Ukrainian name only; spec and note sources sit by their fields', () => {
    setup();
    const header = screen.getByRole('rowheader', { name: 'Іваненко Марія' });
    expect(header.getAttribute('lang')).toBe('uk');
    const spec = input('Спеціальність', 'Іваненко');
    const src = document.getElementById(spec.getAttribute('aria-describedby')!.split(' ')[0]!)!;
    expect(src.textContent).toBe('Терапевт');
  });

  it('keeps edits typed while a save was in flight', async () => {
    const api = setup();
    let release!: () => void;
    api.gate['PATCH /api/languages/de/translations'] = new Promise<void>((r) => (release = r));
    const user = userEvent.setup();
    await user.type(input('ПІБ', 'Іваненко'), 'Ivanenko');
    await user.click(save());
    await waitFor(() => expect(api.mutations()).toHaveLength(1));
    await user.type(input('ПІБ', 'Згурський'), 'Zghurskyi');
    release();
    expect(await screen.findByText(/Змінено лікарів: 1/)).toBeTruthy();
    expect(input('ПІБ', 'Згурський').value).toBe('Zghurskyi');
    expect(input('ПІБ', 'Іваненко').value).toBe('Ivanenko');
    expect(save().textContent).toBe('Зберегти (змін: 1)');
  });

  it('an invalid row 140 of 150 hidden by a filter: filters reset, rows shown up to it, focus on it', async () => {
    const many = Array.from({ length: 150 }, (_, i) =>
      doctorRow(`r${i}`, i < 140 ? 1 : 2, {
        spec: `Спец ${i}`,
        name: `Лікар ${String(i).padStart(3, '0')}`,
      }),
    );
    const api = setup(many);
    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText('Поверх'), 'Поверх 2');
    await user.click(input('Спеціальність', 'Лікар 140'));
    await user.paste('a\u202Eb');
    await user.selectOptions(screen.getByLabelText('Поверх'), 'Поверх 1');
    expect(screen.queryByRole('textbox', { name: /Лікар 140/ })).toBeNull();
    await user.click(save());
    await waitFor(() => expect(document.activeElement).toBe(input('Спеціальність', 'Лікар 140')));
    expect(screen.getAllByRole('row')).toHaveLength(1 + 141);
    expect(api.mutations()).toEqual([]);
  });

  describe('fillDrafts seam rules', () => {
    const rowsWithBlank = [doctorRow('x1', 1, { spec: 'Терапевт', name: 'Іваненко', note: '' })];
    it('skips fields without a Ukrainian text', async () => {
      let result: unknown;
      setup(rowsWithBlank, {
        toolbarExtras: ({ fillDrafts }) => (
          <button
            type="button"
            onClick={() => (result = fillDrafts({ x1: { note: 'N', name: 'I' } }))}
          >
            fill
          </button>
        ),
      });
      await userEvent.setup().click(screen.getByRole('button', { name: 'fill' }));
      expect(result).toEqual({ filled: 1, skipped: 0 });
      expect(save().textContent).toBe('Зберегти (змін: 1)');
    });
    it('does nothing without the right to edit', async () => {
      let result: unknown;
      const api = setup(rowsWithBlank, {
        canEdit: false,
        toolbarExtras: ({ fillDrafts }) => (
          <button type="button" onClick={() => (result = fillDrafts({ x1: { name: 'I' } }))}>
            fill
          </button>
        ),
      });
      await userEvent.setup().click(screen.getByRole('button', { name: 'fill' }));
      expect(result).toEqual({ filled: 0, skipped: 0 });
      expect(api.mutations()).toEqual([]);
    });
  });
});

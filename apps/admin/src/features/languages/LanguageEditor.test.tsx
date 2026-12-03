// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Role } from '@medtablo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRoute } from '../../app/router.js';
import { LanguageEditor } from './LanguageEditor.js';
import { doctorRow, floorRow, installApi, type Api } from './testApi.js';

beforeEach(() => {
  window.location.hash = '#/languages/de';
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.location.hash = '';
});

/** Keeps the router's single hash listener alive, like the shell does. */
function Router({ role }: { role: Role }) {
  useRoute(['languages', 'schedule']);
  return <LanguageEditor code="de" role={role} />;
}

function setup(role: Role = 'admin', over: Partial<Api> = {}) {
  const api = installApi({
    doctors: [doctorRow('d1', 1, { spec: 'Терапевт', name: 'Іваненко Марія' })],
    floors: [floorRow('f1', 1, { name: 'Перший', shelter: 'Підвал' })],
    ...over,
  });
  render(<Router role={role} />);
  return api;
}

const tab = (name: string | RegExp) => screen.getByRole('tab', { name });
const strField = (key: string) =>
  document.querySelector<HTMLInputElement>(`input[data-key="${key}"]`)!;
const findStr = async (key: string) => {
  await waitFor(() => expect(strField(key)).toBeTruthy());
  return strField(key);
};

describe('LanguageEditor', () => {
  it('has ARIA tabs: tablist, selected tab, tabpanel labelled by it, roving tabindex', async () => {
    setup();
    await screen.findByRole('tablist', { name: 'Розділи перекладу' });
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Рядки', 'Лікарі', 'Поверхи']);
    expect(tabs.map((t) => t.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false']);
    expect(tabs.map((t) => t.getAttribute('tabindex'))).toEqual(['0', '-1', '-1']);
    const panel = screen.getByRole('tabpanel');
    expect(panel.getAttribute('aria-labelledby')).toBe(tabs[0]!.id);
    expect(tabs[0]!.getAttribute('aria-controls')).toBe(panel.id);
    // only the selected tab controls the (single) panel
    expect(tabs.slice(1).map((t) => t.getAttribute('aria-controls'))).toEqual([null, null]);
  });

  it('arrow keys, Home and End move the focus; Enter selects (manual activation)', async () => {
    setup();
    const user = userEvent.setup();
    await screen.findByRole('tablist');
    tab('Рядки').focus();
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(tab('Лікарі'));
    expect(tab('Рядки').getAttribute('aria-selected')).toBe('true'); // not selected by moving
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(tab('Поверхи'));
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(tab('Рядки')); // wraps
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(tab('Поверхи'));
    await user.keyboard('{Home}');
    expect(document.activeElement).toBe(tab('Рядки'));
    await user.keyboard('{ArrowRight}{Enter}');
    expect(tab('Лікарі').getAttribute('aria-selected')).toBe('true');
    expect(tab('Лікарі').getAttribute('tabindex')).toBe('0');
    expect(await screen.findByRole('table', { name: /Переклади лікарів/ })).toBeTruthy();
    await user.keyboard('{ArrowRight}');
    await user.keyboard(' ');
    expect(await screen.findByRole('table', { name: /Переклади поверхів/ })).toBeTruthy();
  });

  it('loads translations only when first needed, once for doctors and floors together', async () => {
    const api = setup();
    const user = userEvent.setup();
    await screen.findByRole('tablist');
    expect(api.calls.some((c) => c.url.endsWith('/translations'))).toBe(false);
    await user.click(tab('Лікарі'));
    await screen.findByRole('table', { name: /лікарів/ });
    await user.click(tab('Поверхи'));
    await screen.findByRole('table', { name: /поверхів/ });
    expect(api.calls.filter((c) => c.url === '/api/languages/de/translations')).toHaveLength(1);
  });

  describe('unsaved changes guard', () => {
    async function dirtyStrings() {
      const api = setup();
      const user = userEvent.setup();
      await screen.findByRole('tablist');
      await user.type(await findStr('name'), 'Name');
      return { api, user };
    }

    it('tab switch asks first; "stay" keeps the tab and the draft', async () => {
      const { user } = await dirtyStrings();
      await user.click(tab('Лікарі'));
      const dialog = await screen.findByRole('alertdialog', { name: 'Є незбережені зміни' });
      expect(document.activeElement).toBe(
        within(dialog).getByRole('button', { name: 'Залишитись' }),
      );
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(tab('Рядки').getAttribute('aria-selected')).toBe('true');
      expect(strField('name').value).toBe('Name');
      expect(document.activeElement).toBe(tab('Лікарі')); // focus returned to the opener
    });

    it('"leave" switches the tab and drops the draft', async () => {
      const { user } = await dirtyStrings();
      await user.click(tab('Лікарі'));
      await user.click(await screen.findByRole('button', { name: 'Піти без збереження' }));
      expect(tab('Лікарі').getAttribute('aria-selected')).toBe('true');
      await user.click(tab('Рядки'));
      expect(screen.queryByRole('alertdialog')).toBeNull(); // clean again: no question
      expect(strField('name').value).toBe('');
    });

    it('a clean tab switches without a question', async () => {
      setup();
      const user = userEvent.setup();
      await screen.findByRole('tablist');
      await user.click(tab('Лікарі'));
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });

    it('a route change (any admin link, back/forward) is held, then goes through on "leave"', async () => {
      const { user } = await dirtyStrings();
      act(() => {
        window.location.hash = '#/schedule';
      });
      const dialog = await screen.findByRole('alertdialog');
      await waitFor(() => expect(window.location.hash).toBe('#/languages/de')); // undone
      expect(strField('name').value).toBe('Name'); // the editor was never unmounted
      await user.click(within(dialog).getByRole('button', { name: 'Піти без збереження' }));
      await waitFor(() => expect(window.location.hash).toBe('#/schedule'));
    });

    it('a language switch through the select is guarded the same way', async () => {
      const { user } = await dirtyStrings();
      await user.selectOptions(screen.getByLabelText('Інша мова'), 'English (en)');
      expect(await screen.findByRole('alertdialog')).toBeTruthy();
      await waitFor(() => expect(window.location.hash).toBe('#/languages/de'));
    });

    it('beforeunload is prevented only while there are unsaved changes', async () => {
      setup();
      const user = userEvent.setup();
      const fire = () => {
        const e = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(e);
        return e.defaultPrevented;
      };
      await screen.findByRole('tablist');
      expect(fire()).toBe(false);
      await user.type(await findStr('name'), 'Name');
      expect(fire()).toBe(true);
      await user.click(screen.getByRole('button', { name: 'Скасувати зміни' }));
      expect(fire()).toBe(false);
    });

    it('after a successful save the guard is off', async () => {
      const { user } = await dirtyStrings();
      await user.click(screen.getByRole('button', { name: /^Зберегти/ }));
      await screen.findByText(/Збережено\. Змінено рядків: 1/);
      await user.click(tab('Лікарі'));
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });

    it('dirty doctors and floors tabs are guarded too', async () => {
      setup();
      const user = userEvent.setup();
      await screen.findByRole('tablist');
      await user.click(tab('Лікарі'));
      await user.type(await screen.findByRole('textbox', { name: /^ПІБ Іваненко/ }), 'I');
      await user.click(tab('Поверхи'));
      expect(await screen.findByRole('alertdialog')).toBeTruthy();
    });
  });

  describe('roles', () => {
    it('admin edits everything', async () => {
      setup('admin');
      const user = userEvent.setup();
      await findStr('name');
      await user.click(tab('Лікарі'));
      expect(await screen.findByRole('textbox', { name: /^ПІБ Іваненко/ })).toBeTruthy();
      await user.click(tab('Поверхи'));
      expect(await screen.findByRole('textbox', { name: /^Назва закладу$/ })).toBeTruthy();
    });

    it('editor: strings read-only; doctors and floors editable; organization read-only', async () => {
      setup('editor');
      const user = userEvent.setup();
      await screen.findByRole('table');
      expect(document.querySelectorAll('input[data-key]')).toHaveLength(0);
      expect(screen.getByRole('note').textContent).toContain('лише адміністратор');
      await user.click(tab('Лікарі'));
      expect(await screen.findByRole('textbox', { name: /^ПІБ Іваненко/ })).toBeTruthy();
      await user.click(tab('Поверхи'));
      expect(await screen.findByRole('textbox', { name: /^Назва поверху Поверх 1/ })).toBeTruthy();
      expect(screen.queryByRole('textbox', { name: /^Назва закладу$/ })).toBeNull();
    });

    it('viewer: read-only everywhere, no save bar', async () => {
      setup('viewer');
      const user = userEvent.setup();
      await screen.findByRole('table');
      expect(document.querySelectorAll('input[data-key]')).toHaveLength(0);
      for (const name of ['Лікарі', 'Поверхи']) {
        await user.click(tab(name));
        await screen.findByRole('table');
        expect(screen.queryAllByRole('textbox')).toHaveLength(0);
        expect(screen.queryByRole('button', { name: /^Зберегти/ })).toBeNull();
      }
    });
  });

  it('the heading takes the focus when the editor opens; "back" links to the list', async () => {
    setup();
    const heading = await screen.findByRole('heading', { name: 'Переклади: Deutsch (de)' });
    expect(document.activeElement).toBe(heading);
    expect(screen.getByRole('link', { name: '← Усі мови' }).getAttribute('href')).toBe(
      '#/languages',
    );
  });

  it('an unknown language says so, with a way back', async () => {
    installApi();
    render(<LanguageEditor code="xx" role="admin" />);
    expect((await screen.findByRole('alert')).textContent).toContain('Такої мови немає');
    expect(screen.getByRole('link', { name: '← Усі мови' })).toBeTruthy();
  });

  it('Ukrainian has no editor', async () => {
    installApi();
    render(<LanguageEditor code="uk" role="admin" />);
    expect(await screen.findByText(/Українська — основна мова табло/)).toBeTruthy();
    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('document title and lang attributes name the language', async () => {
    setup();
    const heading = await screen.findByRole('heading', { name: 'Переклади: Deutsch (de)' });
    await waitFor(() => expect(document.title).toBe('Переклади: Deutsch (de) — Мови — МедТабло'));
    expect(heading.querySelector('[lang="de"]')?.textContent).toBe('Deutsch');
    const options = [...(screen.getByLabelText('Інша мова') as HTMLSelectElement).options];
    expect(options.map((o) => o.lang)).toEqual(['en', 'de']);
    cleanup();
    expect(document.title).toBe('Мови — МедТабло');
  });

  it('an unknown language gets its own document title', async () => {
    installApi();
    render(<LanguageEditor code="xx" role="admin" />);
    await screen.findByRole('alert');
    await waitFor(() => expect(document.title).toBe('Мову не знайдено — Мови — МедТабло'));
  });
});

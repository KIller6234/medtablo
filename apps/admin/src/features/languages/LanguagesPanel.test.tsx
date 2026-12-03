// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errBody, json } from '../../test/helpers.js';
import { LanguagesPanel } from './LanguagesPanel.js';
import { installApi, item, type Api } from './testApi.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup(admin = true, over: Partial<Api> = {}) {
  const api = installApi({
    list: [
      item('uk', 'Українська', { inRotation: true, strings: { done: 36, total: 36 } }),
      item('en', 'English', { strings: { done: 36, total: 36 } }),
      item('de', 'Deutsch', {
        strings: { done: 2, total: 36 },
        doctors: { done: 5, total: 12 },
        floors: { done: 1, total: 4 },
      }),
      item('pl', 'Polski'),
    ],
    rotation: { langs: ['uk'], seconds: 15 },
    ...over,
  });
  render(<LanguagesPanel canManage={admin} />);
  return api;
}

const rowOf = (code: string) => document.querySelector<HTMLElement>(`li[data-code="${code}"]`)!;
const box = (name: RegExp) => screen.getByRole('checkbox', { name }) as HTMLInputElement;
const seconds = () => screen.getByLabelText('Змінювати мову кожні (секунд)') as HTMLInputElement;
const save = () => screen.getByRole('button', { name: 'Зберегти мови' });
const loaded = () => screen.findByLabelText('Змінювати мову кожні (секунд)');
const shownList = () => screen.getByRole('group', { name: 'Показуються на табло (по черзі)' });
const hiddenList = () => screen.getByRole('group', { name: 'Не показуються' });
const order = (el: HTMLElement) =>
  within(el)
    .queryAllByRole('checkbox')
    .map((c) => c.getAttribute('data-code'));

describe('LanguagesPanel: one list', () => {
  it('shown languages first (rotation order, numbered), the others under «Не показуються»', async () => {
    setup(true, { rotation: { langs: ['en', 'uk'], seconds: 15 } });
    await loaded();
    expect(order(shownList())).toEqual(['en', 'uk']);
    expect(order(hiddenList())).toEqual(['de', 'pl']);
    expect(within(rowOf('en')).getByText('Позиція 1')).toBeTruthy();
    expect(within(rowOf('de')).queryByRole('button', { name: /Перемістити/ })).toBeNull();
    // one list, one switch per language: no separate "enabled" checkbox
    expect(screen.getAllByRole('checkbox')).toHaveLength(4);
    expect(screen.getByRole('group', { name: 'Які мови показувати' })).toBeTruthy();
  });

  it('shows counters as text and readable progress, flat chips, lang on names', async () => {
    setup();
    await loaded();
    const de = within(rowOf('de'));
    expect(de.getByRole('progressbar', { name: 'Рядки табло: перекладено 2 з 36' })).toBeTruthy();
    expect(de.getByRole('progressbar', { name: 'Лікарі: перекладено 5 з 12' })).toBeTruthy();
    expect(de.getByText('2 з 36').getAttribute('aria-hidden')).toBe('true');
    expect(within(rowOf('uk')).getByText('вбудована')).toBeTruthy();
    expect(within(rowOf('uk')).getByText('на табло зараз')).toBeTruthy();
    expect(de.getByText('Deutsch').getAttribute('lang')).toBe('de');
  });

  it("'Немає перекладів': a visible badge with an icon and a hint, only when nothing is translated", async () => {
    setup();
    await loaded();
    const pl = rowOf('pl');
    expect(within(pl).getByText('Немає перекладів').parentElement!.textContent).toBe(
      '⚠ Немає перекладів',
    );
    const hint = within(pl).getByText(/табло показує цю мову українською/);
    expect(box(/^Polski/).getAttribute('aria-describedby')).toBe(hint.id);
    expect(within(rowOf('de')).queryByText('Немає перекладів')).toBeNull();
    expect(within(rowOf('en')).queryByText('Немає перекладів')).toBeNull();
  });

  it('checking adds to the end, moving reorders, one save sends order and interval', async () => {
    const api = setup();
    const user = userEvent.setup();
    await loaded();
    await user.click(box(/^Deutsch/));
    expect(order(shownList())).toEqual(['uk', 'de']);
    expect(document.activeElement).toBe(box(/^Deutsch/));
    expect(await screen.findByText('«Deutsch» додано: позиція 2 з 2')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Перемістити «Deutsch» вище' }));
    expect(order(shownList())).toEqual(['de', 'uk']);
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Перемістити «Deutsch» нижче' }),
    );
    await user.clear(seconds());
    await user.type(seconds(), '30');
    await user.click(save());
    await waitFor(() =>
      expect(api.mutations()).toEqual([
        {
          method: 'PUT',
          url: '/api/settings/lang-rotation',
          body: { langs: ['de', 'uk'], seconds: 30 },
        },
      ]),
    );
    expect(await screen.findByText(/Збережено\. Табло оновиться/)).toBeTruthy();
    expect(await within(rowOf('de')).findByText('на табло зараз')).toBeTruthy();
  });

  it('showing a switched-off language is ONE request (the server enables it atomically)', async () => {
    const api = setup(true, {
      list: [item('uk', 'Українська'), item('en', 'English', { enabled: false })],
    });
    const user = userEvent.setup();
    await loaded();
    expect(order(hiddenList())).toEqual(['en']);
    await user.click(box(/^English/));
    await user.click(save());
    await waitFor(() =>
      expect(api.mutations()).toEqual([
        {
          method: 'PUT',
          url: '/api/settings/lang-rotation',
          body: { langs: ['uk', 'en'], seconds: 15 },
        },
      ]),
    );
  });

  it('unsaved choice: rows say "зміниться після збереження", a note follows the list, then saved = clean', async () => {
    setup();
    const user = userEvent.setup();
    await loaded();
    expect(screen.queryByText('зміниться після збереження')).toBeNull();
    await user.click(box(/^Deutsch/));
    expect(within(rowOf('de')).getByText('зміниться після збереження')).toBeTruthy();
    expect(within(rowOf('uk')).queryByText('зміниться після збереження')).toBeNull();
    expect(screen.getByText('Є незбережені зміни — натисніть «Зберегти мови».')).toBeTruthy();
    // moving uk below de changes uk's position too
    await user.click(screen.getByRole('button', { name: 'Перемістити «Deutsch» вище' }));
    expect(within(rowOf('uk')).getByText('зміниться після збереження')).toBeTruthy();
    await user.click(save());
    await screen.findByText(/Збережено\. Табло оновиться/);
    expect(screen.queryByText('зміниться після збереження')).toBeNull();
    expect(screen.queryByText(/Є незбережені зміни/)).toBeNull();
  });

  it('the list is guarded too: unsaved choice + beforeunload; clean = no prompt', async () => {
    setup();
    const user = userEvent.setup();
    await loaded();
    const fire = () => {
      const e = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(fire()).toBe(false);
    await user.click(box(/^Deutsch/));
    expect(fire()).toBe(true);
    await user.click(box(/^Deutsch/));
    expect(fire()).toBe(false);
  });

  it('no arrows while only one language is shown', async () => {
    setup();
    await loaded();
    expect(within(rowOf('uk')).queryByRole('button', { name: /Перемістити/ })).toBeNull();
    expect(within(rowOf('uk')).getByText('Позиція 1')).toBeTruthy();
  });

  it('unchecking keeps focus on the moved checkbox and announces it', async () => {
    setup(true, { rotation: { langs: ['uk', 'en'], seconds: 15 } });
    const user = userEvent.setup();
    await loaded();
    await user.click(box(/^Українська/));
    expect(order(hiddenList())[0]).toBe('uk');
    expect(document.activeElement).toBe(box(/^Українська/));
    expect(await screen.findByText('«Українська» прибрано з показу')).toBeTruthy();
  });

  it('keyboard alone: space toggles, enter moves', async () => {
    setup();
    const user = userEvent.setup();
    await loaded();
    box(/^Deutsch/).focus();
    await user.keyboard(' ');
    expect(box(/^Deutsch/).checked).toBe(true);
    screen.getByRole('button', { name: 'Перемістити «Deutsch» вище' }).focus();
    await user.keyboard('{Enter}');
    expect(order(shownList())).toEqual(['de', 'uk']);
  });

  it('nothing to save without changes', async () => {
    const api = setup();
    const user = userEvent.setup();
    await loaded();
    expect(save().getAttribute('aria-disabled')).toBe('true');
    await user.click(save());
    expect(api.mutations()).toEqual([]);
  });

  it.each(['9', '61', '', '1.5', 'abc'])('refuses %j seconds with a linked error', async (v) => {
    const api = setup();
    const user = userEvent.setup();
    await loaded();
    await user.clear(seconds());
    if (v) await user.type(seconds(), v);
    await user.click(save());
    const msg = await screen.findByText('Вкажіть ціле число секунд від 10 до 60.');
    expect(seconds().getAttribute('aria-describedby')).toContain(msg.id);
    expect(document.activeElement).toBe(seconds());
    expect(api.mutations()).toEqual([]);
  });

  it('refuses an empty choice and focuses the first checkbox', async () => {
    const api = setup();
    const user = userEvent.setup();
    await loaded();
    await user.click(box(/^Українська/));
    await user.click(save());
    expect(await screen.findByText('Виберіть хоча б одну мову.')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getAllByRole('checkbox')[0]);
    expect(api.mutations()).toEqual([]);
  });

  it('a server refusal keeps the draft', async () => {
    const api = setup();
    const user = userEvent.setup();
    await loaded();
    api.fail['PUT /api/settings/lang-rotation'] = () =>
      json(400, errBody('language_unavailable', 'Мова не знайдена або вимкнена'));
    await user.click(box(/^Deutsch/));
    await user.click(save());
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Не вдалося зберегти: Мова не знайдена або вимкнена',
    );
    expect(box(/^Deutsch/).checked).toBe(true);
  });

  it('uk: a note instead of edit/delete; en: no delete', async () => {
    setup();
    await loaded();
    const uk = within(rowOf('uk'));
    expect(uk.queryByRole('button', { name: /Редагувати|Видалити/ })).toBeNull();
    expect(uk.queryByRole('link')).toBeNull();
    expect(uk.getByText(/не редагуються/)).toBeTruthy();
    expect(within(rowOf('en')).queryByRole('button', { name: /Видалити/ })).toBeNull();
    expect(
      within(rowOf('de'))
        .getByRole('link', { name: 'Редагувати переклади: Deutsch' })
        .getAttribute('href'),
    ).toBe('#/languages/de');
  });

  it('read-only for non-admins: positions and the interval as text, no controls except edit links', async () => {
    setup(false, { rotation: { langs: ['uk', 'en'], seconds: 20 } });
    await screen.findByText(/Мова змінюється кожні: 20 с/);
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Додати мову' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Видалити|Перемістити|Зберегти/ })).toBeNull();
    expect(order(shownList())).toEqual([]);
    expect(within(rowOf('en')).getByText('Позиція 2')).toBeTruthy();
    expect(within(rowOf('de')).getByRole('link', { name: /Редагувати/ })).toBeTruthy();
    expect(screen.getByText(/лише адміністратору/)).toBeTruthy();
  });

  it('a failed load offers a retry', async () => {
    const user = userEvent.setup();
    installApi({ fail: { 'GET /api/languages': () => json(500, errBody('x', 'збій')) } });
    render(<LanguagesPanel canManage />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Не вдалося завантажити мови');
    await user.click(within(alert).getByRole('button', { name: 'Спробувати ще раз' }));
    expect(await loaded()).toBeTruthy();
  });

  describe('create dialog', () => {
    async function open() {
      const api = setup();
      const user = userEvent.setup();
      await loaded();
      await user.click(screen.getByRole('button', { name: 'Додати мову' }));
      const dialog = await screen.findByRole('dialog', { name: 'Нова мова' });
      return { api, user, dialog };
    }

    it('focus on code, Tab trapped, Esc closes and returns focus', async () => {
      const { user, dialog } = await open();
      const code = within(dialog).getByLabelText('Код мови');
      expect(document.activeElement).toBe(code);
      await user.tab();
      await user.tab();
      await user.tab();
      expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Додати' }));
      await user.tab();
      expect(document.activeElement).toBe(code);
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Додати мову' }));
    });

    it('validates with the shared schema, errors tied to the fields', async () => {
      const { user, dialog, api } = await open();
      await user.click(within(dialog).getByRole('button', { name: 'Додати' }));
      const code = within(dialog).getByLabelText('Код мови');
      expect(code.getAttribute('aria-describedby')).toContain(
        within(dialog).getByText(/Некоректний код мови/).id,
      );
      await user.type(code, 'de/../x');
      await user.type(within(dialog).getByLabelText('Назва мови'), 'X');
      await user.click(within(dialog).getByRole('button', { name: 'Додати' }));
      expect(code.getAttribute('aria-invalid')).toBe('true');
      expect(api.mutations()).toEqual([]);
    });

    it('creates (canonical code), lands under «Не показуються», the banner leads to its switch', async () => {
      const { user, dialog, api } = await open();
      await user.type(within(dialog).getByLabelText('Код мови'), ' pt-br ');
      await user.type(within(dialog).getByLabelText('Назва мови'), 'Português');
      await user.click(within(dialog).getByRole('button', { name: 'Додати' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(api.mutations()).toEqual([
        { method: 'POST', url: '/api/languages', body: { code: 'pt-BR', name: 'Português' } },
      ]);
      expect(order(hiddenList())).toContain('pt-BR');
      const banner = document.querySelector('[data-created]') as HTMLElement;
      expect(banner.textContent).toContain('позначте її у списку');
      // One visible message: the status says the same only to screen readers.
      await waitFor(() =>
        expect(screen.getByRole('status').textContent).toContain('позначте її у списку'),
      );
      expect(screen.getByRole('status').className).toBe('sr-only');
      await user.click(within(banner).getByRole('button', { name: 'Перейти до мови в списку' }));
      expect(document.activeElement).toBe(box(/^Português/));
    });

    it('maps language_exists and language_limit', async () => {
      const { user, dialog, api } = await open();
      await user.type(within(dialog).getByLabelText('Код мови'), 'de');
      await user.type(within(dialog).getByLabelText('Назва мови'), 'Deutsch');
      await user.click(within(dialog).getByRole('button', { name: 'Додати' }));
      expect(await within(dialog).findByText('Мова з таким кодом уже є.')).toBeTruthy();
      api.fail['POST /api/languages'] = () => json(409, errBody('language_limit', 'x'));
      await user.clear(within(dialog).getByLabelText('Код мови'));
      await user.type(within(dialog).getByLabelText('Код мови'), 'fr');
      await user.click(within(dialog).getByRole('button', { name: 'Додати' }));
      expect((await within(dialog).findByRole('alert')).textContent).toBe(
        'Досягнуто ліміт: не більше 30 мов. Видаліть непотрібну.',
      );
    });
  });

  describe('delete dialog', () => {
    async function open(code: 'de' | 'pl', rotation = ['uk', 'de']) {
      const api = setup(true, { rotation: { langs: rotation, seconds: 15 } });
      const user = userEvent.setup();
      await loaded();
      const name = code === 'de' ? 'Deutsch' : 'Polski';
      await user.click(screen.getByRole('button', { name: `Видалити мову «${name}»` }));
      return { api, user, dialog: await screen.findByRole('alertdialog') };
    }

    it('lists the losses; buttons: cancel (focused), "take off the board", red delete last', async () => {
      const { dialog } = await open('de');
      expect(dialog.textContent).toContain('рядків інтерфейсу табло: 2');
      expect(dialog.textContent).toContain('(спеціальність, ПІБ, примітка): 5');
      expect(dialog.textContent).toContain('поверхів і укриттів: 1');
      expect(
        within(dialog)
          .getAllByRole('button')
          .map((b) => b.textContent),
      ).toEqual(['Скасувати', 'Прибрати з табло', 'Видалити назавжди']);
      expect(document.activeElement).toBe(
        within(dialog).getByRole('button', { name: 'Скасувати' }),
      );
    });

    it('"Прибрати з табло" saves the rotation without it and keeps the language', async () => {
      const { dialog, api, user } = await open('de');
      await user.click(within(dialog).getByRole('button', { name: 'Прибрати з табло' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(api.mutations()).toEqual([
        { method: 'PUT', url: '/api/settings/lang-rotation', body: { langs: ['uk'], seconds: 15 } },
      ]);
      expect(order(hiddenList())).toContain('de');
    });

    it('a language that is not shown gets no "take off" button, only the hint', async () => {
      const { dialog } = await open('pl');
      expect(within(dialog).queryByRole('button', { name: 'Прибрати з табло' })).toBeNull();
      expect(dialog.textContent).toContain('не показується на табло');
    });

    it('Esc cancels and returns focus; delete removes the row and focuses the title', async () => {
      const { user, api } = await open('de');
      await user.keyboard('{Escape}');
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Видалити мову «Deutsch»' }),
      );
      await user.click(screen.getByRole('button', { name: 'Видалити мову «Deutsch»' }));
      await user.click(
        within(await screen.findByRole('alertdialog')).getByRole('button', {
          name: 'Видалити назавжди',
        }),
      );
      await waitFor(() => expect(rowOf('de')).toBeNull());
      expect(api.mutations()).toEqual([
        { method: 'DELETE', url: '/api/languages/de', body: undefined },
      ]);
      await waitFor(() =>
        expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Мови табло' })),
      );
      expect(order(shownList())).toEqual(['uk']);
    });
  });
});

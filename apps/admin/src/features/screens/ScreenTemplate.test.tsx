// @vitest-environment jsdom
// The board constructor in the edit panel of a screen (ADR 0055): template, target, preview, rights and refusals.
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errBody, json } from '../../test/helpers.js';
import { AccessContext } from '../access/AccessProvider.js';
import type { AccessInfo } from '../access/api.js';
import { ScreensPanel } from './ScreensPanel.js';
import { floorOf, installApi, screenOf, type Api } from './testApi.js';

const access = (over: Partial<AccessInfo> = {}): AccessInfo => ({
  status: 'active',
  endsAt: null,
  readOnly: false,
  suspendsAt: null,
  options: [],
  startsAt: null,
  support: null,
  sport: true,
  transport: true,
  ...over,
});

let api: Api;
beforeEach(() => {
  api = installApi({
    floors: [floorOf('f1', 1, 'Перший')],
    screens: [screenOf('a', { name: 'Реєстратура', floorId: 'f1' })],
  });
  api.targets = {
    sport: [
      { id: 'v1', name: 'Басейн' },
      { id: 'v2', name: 'Великий зал' },
    ],
    transport: [{ id: 's1', name: 'Автовокзал' }],
    education: [{ id: 'g1', name: '5-А' }],
  };
});
afterEach(() => vi.unstubAllGlobals());

const renderPanel = (info: AccessInfo | null = access(), canEdit = true) =>
  render(
    <AccessContext.Provider value={info}>
      <ScreensPanel canEdit={canEdit} />
    </AccessContext.Provider>,
  );

async function openEditor(name = 'Реєстратура') {
  await userEvent.click(await screen.findByRole('button', { name: `Перенести: ${name}` }));
  return screen.findByRole('group', { name: `Редагування екрана ${name}` });
}
const tplSelect = (panel: HTMLElement, name = 'Реєстратура') =>
  within(panel).getByRole('combobox', { name: `Шаблон табло екрана ${name}` });
const save = (panel: HTMLElement) =>
  within(panel).getByRole('button', { name: /Зберегти|Зберігаємо/ });
/** Every text the status region has had: a later message replaces an earlier one within a tick. */
function watchStatus(status: HTMLElement): string[] {
  const seen: string[] = [];
  new MutationObserver(() => seen.push(status.textContent ?? '')).observe(status, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  return seen;
}
const sectorCalls = () =>
  vi
    .mocked(fetch)
    .mock.calls.filter(([url]) => /\/api\/(education|sport|culture|transport)\//.test(String(url)));

describe('the template list', () => {
  it('offers the base product and the open ones; the rest are view-only, after them', async () => {
    renderPanel();
    const panel = await openEditor();
    const select = tplSelect(panel);
    const open = within(within(select).getByRole('group', { name: 'Доступні' }));
    expect(open.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Лікарі (МедТабло)',
      'Тренування (спорт)',
      'Відправлення (транспорт)',
    ]);
    const locked = within(within(select).getByRole('group', { name: /Немає доступу/ }));
    expect(locked.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Розклад занять (освіта) — лише перегляд',
      'Афіша (культура) — лише перегляд',
    ]);
  });

  it('asks for no target list until a sector template is chosen', async () => {
    renderPanel();
    const panel = await openEditor();
    expect(sectorCalls()).toHaveLength(0);
    expect(within(panel).queryByRole('combobox', { name: /Зал екрана/ })).toBeNull();
    await userEvent.selectOptions(tplSelect(panel), 'sport');
    await waitFor(() => expect(sectorCalls()).toHaveLength(1));
    expect(String(sectorCalls()[0]![0])).toBe('/api/sport/overview');
  });
});

describe('saving a template with its target', () => {
  it('Save waits for a target: the choice is conscious, then one PATCH carries all', async () => {
    renderPanel();
    const panel = await openEditor();
    await userEvent.selectOptions(tplSelect(panel), 'sport');
    const target = await within(panel).findByRole('combobox', { name: 'Зал екрана Реєстратура' });
    await waitFor(() => expect(target.hasAttribute('disabled')).toBe(false));
    expect((target as HTMLSelectElement).value).toBe('');
    expect(save(panel).getAttribute('aria-disabled')).toBe('true');
    await userEvent.click(save(panel));
    expect(api.mutations()).toHaveLength(0);

    await userEvent.selectOptions(target, 'Великий зал');
    expect(save(panel).getAttribute('aria-disabled')).toBeNull();
    await userEvent.click(save(panel));
    await waitFor(() => expect(api.mutations()).toHaveLength(1));
    expect(api.mutations()[0]).toMatchObject({
      method: 'PATCH',
      url: '/api/screens/a',
      body: { template: 'sport', sportVenueId: 'v2' },
    });
  });

  it('"all" is a choice of its own and is sent as null', async () => {
    renderPanel();
    const panel = await openEditor();
    await userEvent.selectOptions(tplSelect(panel), 'transport');
    const target = await within(panel).findByRole('combobox', {
      name: 'Зупинка екрана Реєстратура',
    });
    await waitFor(() => expect(target.hasAttribute('disabled')).toBe(false));
    await userEvent.selectOptions(target, 'Усі зупинки');
    await userEvent.click(save(panel));
    await waitFor(() => expect(api.mutations()).toHaveLength(1));
    expect(api.mutations()[0]!.body).toEqual({ template: 'transport', transportStopId: null });
  });

  it('a change of the template resets the target to "choose"', async () => {
    renderPanel(access({ education: true }));
    const panel = await openEditor();
    await userEvent.selectOptions(tplSelect(panel), 'sport');
    const target = await within(panel).findByRole('combobox', { name: 'Зал екрана Реєстратура' });
    await waitFor(() => expect(target.hasAttribute('disabled')).toBe(false));
    await userEvent.selectOptions(target, 'Басейн');
    await userEvent.selectOptions(tplSelect(panel), 'education');
    const group = await within(panel).findByRole('combobox', { name: 'Група екрана Реєстратура' });
    expect((group as HTMLSelectElement).value).toBe('');
    expect(save(panel).getAttribute('aria-disabled')).toBe('true');
  });

  it('back to the medical board: only the template is sent (the server clears the target)', async () => {
    api.screens = [
      screenOf('a', { name: 'Реєстратура', floorId: 'f1', template: 'sport', sportVenueId: 'v1' }),
    ];
    renderPanel();
    const panel = await openEditor();
    expect((tplSelect(panel) as HTMLSelectElement).value).toBe('sport');
    await userEvent.selectOptions(tplSelect(panel), 'medical');
    await userEvent.click(save(panel));
    await waitFor(() => expect(api.mutations()).toHaveLength(1));
    expect(api.mutations()[0]!.body).toEqual({ template: 'medical' });
  });

  it('nothing changed: nothing is sent, the target of the current template is kept', async () => {
    api.screens = [
      screenOf('a', { name: 'Реєстратура', floorId: 'f1', template: 'sport', sportVenueId: 'v2' }),
    ];
    renderPanel();
    const panel = await openEditor();
    const target = await within(panel).findByRole('combobox', { name: 'Зал екрана Реєстратура' });
    await waitFor(() => expect(target.hasAttribute('disabled')).toBe(false));
    expect((target as HTMLSelectElement).value).toBe('v2');
    await userEvent.click(save(panel));
    await waitFor(() => expect(screen.queryByRole('group', { name: /Редагування/ })).toBeNull());
    expect(api.mutations()).toHaveLength(0);
  });

  it('a new target of the same template is sent with the template', async () => {
    api.screens = [
      screenOf('a', { name: 'Реєстратура', floorId: 'f1', template: 'sport', sportVenueId: 'v2' }),
    ];
    renderPanel();
    const panel = await openEditor();
    const target = await within(panel).findByRole('combobox', { name: 'Зал екрана Реєстратура' });
    await waitFor(() => expect(target.hasAttribute('disabled')).toBe(false));
    await userEvent.selectOptions(target, 'Басейн');
    await userEvent.click(save(panel));
    await waitFor(() => expect(api.mutations()).toHaveLength(1));
    expect(api.mutations()[0]!.body).toEqual({ template: 'sport', sportVenueId: 'v1' });
  });
});

describe('a list that does not load', () => {
  it('is an alert with a retry, and Save stays off until the list is there', async () => {
    api.fail['GET /api/sport/overview'] = () =>
      json(500, errBody('internal', 'Сервер недоступний'));
    renderPanel();
    const panel = await openEditor();
    await userEvent.selectOptions(tplSelect(panel), 'sport');
    const alert = await within(panel).findByRole('alert');
    expect(alert.textContent).toContain('Не вдалося завантажити список');
    expect(save(panel).getAttribute('aria-disabled')).toBe('true');
    delete api.fail['GET /api/sport/overview'];
    await userEvent.click(within(alert).getByRole('button', { name: 'Спробувати ще раз' }));
    const target = await within(panel).findByRole('combobox', { name: 'Зал екрана Реєстратура' });
    await waitFor(() => expect(target.hasAttribute('disabled')).toBe(false));
    expect(within(panel).queryByRole('alert')).toBeNull();
  });
});

describe('rights', () => {
  it('an account limited to branches never gets "all"', async () => {
    api.allFloorsAllowed = false;
    renderPanel();
    const panel = await openEditor();
    await userEvent.selectOptions(tplSelect(panel), 'sport');
    const target = await within(panel).findByRole('combobox', { name: 'Зал екрана Реєстратура' });
    await waitFor(() => expect(target.hasAttribute('disabled')).toBe(false));
    expect(within(target).queryByRole('option', { name: 'Усі зали' })).toBeNull();
    expect(within(target).getAllByRole('option')).toHaveLength(3);
  });

  it('a viewer sees the template of every screen and no editor', async () => {
    api.screens = [
      screenOf('a', { name: 'Реєстратура', floorId: 'f1' }),
      screenOf('b', { name: 'Зал', template: 'sport' }),
    ];
    renderPanel(access(), false);
    await screen.findByRole('table');
    expect(screen.getByRole('columnheader', { name: 'Табло' })).toBeTruthy();
    expect(
      within(screen.getByRole('row', { name: /Зал/ })).getByText('Тренування (спорт)'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Перенести/ })).toBeNull();
  });

  it('a closed product: the template stays read-only, it is not sent again, another one can be chosen', async () => {
    api.screens = [
      screenOf('a', { name: 'Реєстратура', floorId: 'f1', template: 'sport', sportVenueId: 'v1' }),
    ];
    renderPanel(access({ sport: false }));
    const panel = await openEditor();
    expect((tplSelect(panel) as HTMLSelectElement).value).toBe('sport');
    expect(within(panel).getByText(/Доступ до продукту завершено/)).toBeTruthy();
    expect(within(panel).queryByRole('combobox', { name: /Зал екрана/ })).toBeNull();
    // The name can still be changed: the template is not part of that write.
    const name = within(panel).getByRole('textbox');
    await userEvent.clear(name);
    await userEvent.type(name, 'Нова назва');
    await userEvent.click(save(panel));
    await waitFor(() => expect(api.mutations()).toHaveLength(1));
    expect(api.mutations()[0]!.body).toEqual({ name: 'Нова назва' });
  });

  it('a closed product can be left for an open one', async () => {
    api.screens = [
      screenOf('a', { name: 'Реєстратура', floorId: 'f1', template: 'sport', sportVenueId: 'v1' }),
    ];
    renderPanel(access({ sport: false }));
    const panel = await openEditor();
    await userEvent.selectOptions(tplSelect(panel), 'medical');
    await userEvent.click(save(panel));
    await waitFor(() => expect(api.mutations()).toHaveLength(1));
    expect(api.mutations()[0]!.body).toEqual({ template: 'medical' });
  });

  it('a template without access can be previewed but never saved', async () => {
    renderPanel();
    const panel = await openEditor();
    await userEvent.selectOptions(tplSelect(panel), 'culture');
    expect(within(panel).getByText(/Немає доступу до цього продукту/)).toBeTruthy();
    expect(save(panel).getAttribute('aria-disabled')).toBe('true');
    expect(within(panel).queryByRole('combobox', { name: /Зал екрана/ })).toBeNull();
    await userEvent.click(save(panel));
    expect(api.mutations()).toHaveLength(0);
    // Preview stays available.
    expect(
      within(panel).getByRole('link', { name: 'Переглянути шаблон' }).getAttribute('href'),
    ).toBe('/?preview=culture&theme=blue');
  });

  it('the server refusal (access not started) stays beside the template field with the choice kept', async () => {
    api.fail['PATCH /api/screens/a'] = () =>
      json(
        403,
        errBody(
          'access_not_started',
          'Доступ ще не розпочато: кабінет доступний лише для перегляду до дати початку',
        ),
      );
    renderPanel();
    const panel = await openEditor();
    await userEvent.selectOptions(tplSelect(panel), 'transport');
    const target = await within(panel).findByRole('combobox', {
      name: 'Зупинка екрана Реєстратура',
    });
    await waitFor(() => expect(target.hasAttribute('disabled')).toBe(false));
    await userEvent.selectOptions(target, 'Автовокзал');
    await userEvent.click(save(panel));
    const select = tplSelect(panel);
    await waitFor(() => expect(select.getAttribute('aria-invalid')).toBe('true'));
    expect(
      within(panel).getByText(/Доступ ще не розпочато, кабінет лише для перегляду/),
    ).toBeTruthy();
    expect(document.activeElement).toBe(select);
    expect((select as HTMLSelectElement).value).toBe('transport');
    expect(save(panel).getAttribute('aria-disabled')).toBeNull();
  });
});

describe('the preview', () => {
  it('is a link to a new tab with the chosen theme and language, placed after them, and writes nothing', async () => {
    renderPanel();
    const panel = await openEditor();
    await userEvent.selectOptions(tplSelect(panel), 'sport');
    await userEvent.selectOptions(
      within(panel).getByRole('combobox', { name: 'Тема перегляду' }),
      'contrast',
    );
    await userEvent.selectOptions(
      within(panel).getByRole('combobox', { name: 'Мова перегляду' }),
      'en',
    );
    const link = within(panel).getByRole('link', { name: 'Переглянути шаблон' });
    expect(link.getAttribute('href')).toBe('/?preview=sport&theme=contrast&lang=en');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener');
    const hint = document.getElementById(link.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toMatch(/новій вкладці/);
    // After the selects it depends on, in the reading order.
    const lang = within(panel).getByRole('combobox', { name: 'Мова перегляду' });
    expect(lang.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(api.mutations()).toHaveLength(0);
  });
});

describe('what a screen reader is told (M1)', () => {
  it('one status region exists before anything changes and carries the messages', async () => {
    renderPanel();
    const panel = await openEditor();
    const status = within(panel).getByRole('status');
    expect(status.textContent).toBe('');
    const seen = watchStatus(status);
    await userEvent.selectOptions(tplSelect(panel), 'sport');
    expect(within(panel).getByRole('status')).toBe(status);
    expect(seen).toContain(
      'Обрано шаблон Тренування (спорт). Оберіть зал: без цього зберегти не можна',
    );
    await waitFor(() => expect(status.textContent).toBe('Список завантажено: 2'));
    expect(within(panel).getAllByRole('status')).toHaveLength(1);
  });

  it('back to the current template says the saved target is restored', async () => {
    api.screens = [
      screenOf('a', { name: 'Реєстратура', floorId: 'f1', template: 'sport', sportVenueId: 'v1' }),
    ];
    renderPanel();
    const panel = await openEditor();
    const seen = watchStatus(within(panel).getByRole('status'));
    await userEvent.selectOptions(tplSelect(panel), 'transport');
    await userEvent.selectOptions(tplSelect(panel), 'sport');
    expect(seen).toContain('Збережену ціль відновлено');
  });
});

describe('a blocked Save explains itself (M2)', () => {
  it('points at the hint, and a click puts the problem on the field and focuses it', async () => {
    renderPanel();
    const panel = await openEditor();
    await userEvent.selectOptions(tplSelect(panel), 'sport');
    const target = await within(panel).findByRole('combobox', { name: 'Зал екрана Реєстратура' });
    await waitFor(() => expect(target.hasAttribute('disabled')).toBe(false));
    const why = document.getElementById(save(panel).getAttribute('aria-describedby') ?? '');
    expect(why?.textContent).toMatch(/Оберіть значення зі списку/);
    await userEvent.click(save(panel));
    expect(api.mutations()).toHaveLength(0);
    expect(target.getAttribute('aria-invalid')).toBe('true');
    expect(within(panel).getByText('Оберіть зал')).toBeTruthy();
    expect(document.activeElement).toBe(target);
  });

  it('a template without access: the note is read with the select, a click marks the select', async () => {
    renderPanel();
    const panel = await openEditor();
    await userEvent.selectOptions(tplSelect(panel), 'culture');
    const select = tplSelect(panel);
    const note = document.getElementById(select.getAttribute('aria-describedby') ?? '');
    expect(note?.textContent).toMatch(/Немає доступу до цього продукту/);
    expect(save(panel).getAttribute('aria-describedby')).toBe(
      select.getAttribute('aria-describedby'),
    );
    await userEvent.click(save(panel));
    expect(select.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(select);
  });

  it('the note of a closed current template is tied to the select too', async () => {
    api.screens = [
      screenOf('a', { name: 'Реєстратура', floorId: 'f1', template: 'sport', sportVenueId: 'v1' }),
    ];
    renderPanel(access({ sport: false }));
    const panel = await openEditor();
    const note = document.getElementById(tplSelect(panel).getAttribute('aria-describedby') ?? '');
    expect(note?.textContent).toMatch(/Доступ до продукту завершено/);
  });
});

describe('a retry of the list (M3)', () => {
  it('keeps the container, moves focus to the target select and says so', async () => {
    api.fail['GET /api/sport/overview'] = () =>
      json(500, errBody('internal', 'Сервер недоступний'));
    renderPanel();
    const panel = await openEditor();
    await userEvent.selectOptions(tplSelect(panel), 'sport');
    const alert = await within(panel).findByRole('alert');
    const box = alert.parentElement!;
    delete api.fail['GET /api/sport/overview'];
    await userEvent.click(within(alert).getByRole('button', { name: 'Спробувати ще раз' }));
    expect(box.isConnected).toBe(true);
    const target = await within(panel).findByRole('combobox', { name: 'Зал екрана Реєстратура' });
    await waitFor(() => expect(target.hasAttribute('disabled')).toBe(false));
    await waitFor(() => expect(document.activeElement).toBe(target));
    expect(box.isConnected).toBe(true);
    expect(within(panel).getByRole('status').textContent).toBe('Список завантажено: 2');
  });
});

describe('the template list says what is view-only (M4)', () => {
  it('suffixes the locked templates and marks a closed current one', async () => {
    renderPanel();
    let panel = await openEditor();
    const locked = within(within(tplSelect(panel)).getByRole('group', { name: /Немає доступу/ }));
    expect(locked.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Розклад занять (освіта) — лише перегляд',
      'Афіша (культура) — лише перегляд',
    ]);
    cleanup();
    api.screens = [
      screenOf('a', { name: 'Реєстратура', floorId: 'f1', template: 'sport', sportVenueId: 'v1' }),
    ];
    renderPanel(access({ sport: false }));
    panel = await openEditor();
    expect(
      within(tplSelect(panel))
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toContain('Тренування (спорт) (поточний, доступ завершено)');
  });
});

describe('no request for a template that cannot be saved (R2)', () => {
  it('a product without access and a closed current one load no list', async () => {
    renderPanel();
    const panel = await openEditor();
    await userEvent.selectOptions(tplSelect(panel), 'culture');
    expect(within(panel).getByText(/Немає доступу до цього продукту/)).toBeTruthy();
    expect(sectorCalls()).toHaveLength(0);
    cleanup();
    api.screens = [
      screenOf('a', { name: 'Реєстратура', floorId: 'f1', template: 'sport', sportVenueId: 'v1' }),
    ];
    renderPanel(access({ sport: false }));
    await openEditor();
    expect(sectorCalls()).toHaveLength(0);
  });
});

describe('a screen bound to "all" under a branch-limited account (R4)', () => {
  it('shows the state as it is: the select holds "all", it is just not offered again', async () => {
    api.allFloorsAllowed = false;
    api.screens = [
      screenOf('a', { name: 'Реєстратура', floorId: 'f1', template: 'sport', sportVenueId: null }),
    ];
    renderPanel();
    const panel = await openEditor();
    const target = await within(panel).findByRole('combobox', { name: 'Зал екрана Реєстратура' });
    await waitFor(() => expect(target.hasAttribute('disabled')).toBe(false));
    expect((target as HTMLSelectElement).value).toBe('__all');
    await userEvent.selectOptions(target, 'v1');
    expect(within(target).queryByRole('option', { name: 'Усі зали' })).toBeNull();
  });
});

describe('the panel does not leak the choice', () => {
  it('after Cancel nothing is written and the table shows the old template', async () => {
    renderPanel();
    const panel = await openEditor();
    await userEvent.selectOptions(tplSelect(panel), 'sport');
    await userEvent.click(within(panel).getByRole('button', { name: 'Скасувати' }));
    expect(api.mutations()).toHaveLength(0);
    expect(
      within(screen.getByRole('row', { name: /Реєстратура/ })).getByText('Лікарі (МедТабло)'),
    ).toBeTruthy();
  });
});

describe('all corpuses of a university (ADR 0056)', () => {
  const pickEducation = async (
    panel: HTMLElement,
    name = 'Що показувати на екрані Реєстратура',
  ) => {
    await userEvent.selectOptions(tplSelect(panel), 'education');
    const target = await within(panel).findByRole('combobox', { name });
    await waitFor(() => expect(target.hasAttribute('disabled')).toBe(false));
    return target;
  };

  it('a university offers "Усі корпуси" beside the groups, and it is sent as a flag with no group', async () => {
    api.eduMode = 'higher';
    renderPanel(access({ education: true }));
    const panel = await openEditor();
    const target = await pickEducation(panel);
    expect(within(target).getByRole('option', { name: 'Усі корпуси' })).toBeTruthy();
    // The two kinds of choice are named: summaries first, then the groups; the field asks "what to show".
    expect(within(panel).getByText('Що показувати')).toBeTruthy();
    const groups = [...target.querySelectorAll('optgroup')];
    expect(groups.map((g) => g.label)).toEqual(['Зведення', 'Групи']);
    expect([...groups[0]!.querySelectorAll('option')].map((o) => o.textContent)).toEqual([
      'Усі групи',
      'Усі корпуси',
    ]);
    await userEvent.selectOptions(target, 'Усі корпуси');
    await userEvent.click(save(panel));
    await waitFor(() => expect(api.mutations()).toHaveLength(1));
    expect(api.mutations()[0]!.body).toEqual({
      template: 'education',
      eduGroupId: null,
      eduAllBranches: true,
    });
  });

  it('a school never sees it, and a plain "all groups" clears the flag', async () => {
    renderPanel(access({ education: true }));
    const panel = await openEditor();
    const target = await pickEducation(panel, 'Група екрана Реєстратура');
    expect(within(target).queryByRole('option', { name: 'Усі корпуси' })).toBeNull();
    expect(target.querySelector('optgroup')).toBeNull();
    await userEvent.selectOptions(target, 'Усі групи');
    await userEvent.click(save(panel));
    await waitFor(() => expect(api.mutations()).toHaveLength(1));
    expect(api.mutations()[0]!.body).toEqual({
      template: 'education',
      eduGroupId: null,
      eduAllBranches: false,
    });
  });

  it('an account limited to branches never gets it', async () => {
    api.eduMode = 'higher';
    api.allFloorsAllowed = false;
    renderPanel(access({ education: true }));
    const panel = await openEditor();
    const target = await pickEducation(panel, 'Група екрана Реєстратура');
    expect(within(target).queryByRole('option', { name: 'Усі корпуси' })).toBeNull();
    expect(within(target).queryByRole('option', { name: 'Усі групи' })).toBeNull();
  });

  it('a screen that already shows every corpus keeps it, and nothing is sent when nothing changed', async () => {
    api.eduMode = 'higher';
    api.screens = [
      screenOf('a', {
        name: 'Реєстратура',
        floorId: 'f1',
        template: 'education',
        eduGroupId: null,
        eduAllBranches: true,
      }),
    ];
    renderPanel(access({ education: true }));
    const panel = await openEditor();
    const target = await within(panel).findByRole('combobox', {
      name: 'Що показувати на екрані Реєстратура',
    });
    await waitFor(() => expect((target as HTMLSelectElement).value).toBe('__corps'));
    await userEvent.click(save(panel));
    await waitFor(() =>
      expect(within(panel).queryByRole('button', { name: 'Зберігаємо' })).toBeNull(),
    );
    expect(api.mutations()).toHaveLength(0);
  });
});

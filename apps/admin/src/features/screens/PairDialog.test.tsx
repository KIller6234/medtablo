// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errBody, json } from '../../test/helpers.js';
import { ScreensPanel } from './ScreensPanel.js';
import { floorOf, installApi, invalidCode, screenOf, type Api } from './testApi.js';

let api: Api;
const realFocus = HTMLElement.prototype.focus;
beforeEach(() => {
  api = installApi({
    floors: [floorOf('f1', 1, 'Перший'), floorOf('f2', 2)],
    screens: [screenOf('a', { name: 'Реєстратура' })],
  });
  HTMLElement.prototype.focus = function focus(this: HTMLElement, o?: FocusOptions) {
    if (this.closest('[inert]')) return;
    realFocus.call(this, o);
  };
});
afterEach(() => {
  HTMLElement.prototype.focus = realFocus;
  vi.unstubAllGlobals();
});

async function openDialog() {
  render(<ScreensPanel canEdit />);
  await screen.findByRole('table');
  await userEvent.click(screen.getByRole('button', { name: 'Підключити екран' }));
  return screen.getByRole('dialog', { name: 'Підключення екрана' });
}
const typeCode = async (dlg: HTMLElement, code: string) => {
  const input = within(dlg).getByLabelText('Код з екрана');
  await userEvent.clear(input);
  await userEvent.type(input, `${code}{Enter}`);
};
const pairs = () => api.calls.filter((c) => c.url === '/api/screens/pair');
const previews = () => api.calls.filter((c) => c.url === '/api/screens/pair/preview');

describe('connect dialog: code step', () => {
  it('opens on the code field with a numeric keyboard hint and no autofill', async () => {
    const dlg = await openDialog();
    const input = within(dlg).getByLabelText('Код з екрана');
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute('inputmode')).toBe('numeric');
    expect(input.getAttribute('autocomplete')).toBe('off');
    expect(dlg.getAttribute('aria-modal')).toBe('true');
  });

  it('refuses a malformed code on the client without calling the server', async () => {
    const dlg = await openDialog();
    await typeCode(dlg, '12345');
    const input = within(dlg).getByLabelText('Код з екрана');
    expect(await within(dlg).findByText('Введіть 6 цифр з екрана табло')).toBeTruthy();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toContain('-err');
    expect(previews()).toHaveLength(0);
    await typeCode(dlg, '12a456');
    expect(previews()).toHaveLength(0);
  });

  it.each(['123 456', '123-456', '123.456', ' 12 3-4.56 '])(
    'ignores spaces, dashes and dots in the code (%s)',
    async (typed) => {
      const dlg = await openDialog();
      await typeCode(dlg, typed);
      await within(dlg).findByText('Код знайдено');
      expect(previews()[0]!.body).toEqual({ code: '123456' });
    },
  );

  it('starts with the instruction to switch the screen on and read the code', async () => {
    const dlg = await openDialog();
    expect(
      within(dlg).getByText('Увімкніть табло: воно покаже 6-значний код. Введіть його тут'),
    ).toBeTruthy();
  });

  it('shows one uniform message for a wrong, used or expired code and keeps the focus on the field', async () => {
    api.fail['POST /api/screens/pair/preview'] = invalidCode;
    const dlg = await openDialog();
    await typeCode(dlg, '123456');
    const msg = await within(dlg).findByText(
      'Код не знайдено або застарів. Коди діють обмежений час: оновіть код на табло.',
    );
    expect(msg.getAttribute('role')).toBe('alert');
    await waitFor(() =>
      expect(document.activeElement).toBe(within(dlg).getByLabelText('Код з екрана')),
    );
  });

  it('explains the wait on too many failed attempts (429)', async () => {
    api.fail['POST /api/screens/pair/preview'] = () =>
      json(429, {
        error: {
          code: 'pair_rate_limited',
          message: 'x',
          details: { retryAfterSec: 540 },
        },
      });
    const dlg = await openDialog();
    await typeCode(dlg, '123456');
    expect(
      await within(dlg).findByText('Забагато невдалих спроб. Спробуйте за 9 хв.'),
    ).toBeTruthy();
  });

  it('Esc closes the dialog and the focus returns to the connect button', async () => {
    await openDialog();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Підключити екран' })),
    );
    expect(api.mutations()).toHaveLength(0);
  });
});

describe('connect dialog: details step', () => {
  async function toDetails() {
    const dlg = await openDialog();
    await typeCode(dlg, '123456');
    await within(dlg).findByText('Код знайдено');
    return dlg;
  }

  it('shows age, device and network hint, defaults to the first floor and focuses the name', async () => {
    const dlg = await toDetails();
    expect(within(dlg).getByText('Запит на підключення створено 2 хв тому.')).toBeTruthy();
    expect(within(dlg).getByText('Пристрій: Android, версія 2.1.0.')).toBeTruthy();
    expect(within(dlg).getByText(/Табло в іншій мережі/)).toBeTruthy();
    expect((within(dlg).getByRole('combobox') as HTMLSelectElement).value).toBe('f1');
    expect(
      within(dlg)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Поверх 1, Перший', 'Поверх 2', 'Усі поверхи']);
    expect(document.activeElement).toBe(within(dlg).getByLabelText('Назва екрана'));
  });

  it('a screen in another network gets a separate warning that the name field announces', async () => {
    const dlg = await toDetails();
    const note = within(dlg).getByRole('note');
    expect(note.textContent).toMatch(/^Увага\./);
    expect(note.textContent).toMatch(/Табло в іншій мережі/);
    expect(note.querySelector('svg[aria-hidden="true"]')).toBeTruthy();
    expect(within(dlg).getByLabelText('Назва екрана').getAttribute('aria-describedby')).toContain(
      note.id,
    );
  });

  it('keeps the buttons in the same order as the confirm dialog: neutral first, action last', async () => {
    const dlg = await toDetails();
    expect(
      within(dlg)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Скасувати', 'Інший код', 'Підключити']);
  });

  it('requires a name, then pairs, announces and returns the focus to the connect button', async () => {
    const dlg = await toDetails();
    await userEvent.click(within(dlg).getByRole('button', { name: 'Підключити' }));
    expect(await within(dlg).findByText('Вкажіть назву екрана')).toBeTruthy();
    expect(pairs()).toHaveLength(0);
    await userEvent.type(within(dlg).getByLabelText('Назва екрана'), 'Каса');
    await userEvent.selectOptions(within(dlg).getByRole('combobox'), 'Усі поверхи');
    await userEvent.click(within(dlg).getByRole('button', { name: 'Підключити' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(pairs()).toEqual([
      {
        method: 'POST',
        url: '/api/screens/pair',
        body: { code: '123456', name: 'Каса', floorId: null },
      },
    ]);
    expect(await screen.findByText('Екран «Каса» підключено')).toBeTruthy();
    expect(await screen.findByText('Каса')).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Підключити екран' })),
    );
  });

  it('a code that expired meanwhile returns to the code step with the uniform message', async () => {
    const dlg = await toDetails();
    api.fail['POST /api/screens/pair'] = invalidCode;
    await userEvent.type(within(dlg).getByLabelText('Назва екрана'), 'Каса{Enter}');
    expect(await within(dlg).findByLabelText('Код з екрана')).toBeTruthy();
    expect(within(dlg).getByText(/Код не знайдено або застарів/)).toBeTruthy();
  });

  it('floor_not_found and screen_limit are shown without leaving the step', async () => {
    const dlg = await toDetails();
    await userEvent.type(within(dlg).getByLabelText('Назва екрана'), 'Каса');
    api.fail['POST /api/screens/pair'] = () => json(400, errBody('floor_not_found', 'x'));
    await userEvent.click(within(dlg).getByRole('button', { name: 'Підключити' }));
    const floor = within(dlg).getByRole('combobox');
    await waitFor(() => expect(floor.getAttribute('aria-invalid')).toBe('true'));
    api.fail['POST /api/screens/pair'] = () => json(409, errBody('screen_limit', 'x'));
    await userEvent.click(within(dlg).getByRole('button', { name: 'Підключити' }));
    expect(await within(dlg).findByText('Досягнуто ліміт кількості екранів закладу.')).toBeTruthy();
  });

  it('"Інший код" goes back to the code step', async () => {
    const dlg = await toDetails();
    await userEvent.click(within(dlg).getByRole('button', { name: 'Інший код' }));
    expect(within(dlg).getByLabelText('Код з екрана')).toBeTruthy();
  });

  it('traps Tab inside the dialog', async () => {
    const dlg = await toDetails();
    const buttons = within(dlg).getAllByRole('button');
    buttons.at(-1)!.focus();
    await userEvent.tab();
    expect(dlg.contains(document.activeElement)).toBe(true);
    await userEvent.tab({ shift: true });
    expect(dlg.contains(document.activeElement)).toBe(true);
  });
});

describe('connect dialog: floors', () => {
  async function toDetailsWithFailingFloors() {
    api.fail['GET /api/floors?scope=all'] = () => json(500, errBody('internal_error', 'x'));
    return await (async () => {
      const dlg = await openDialog();
      await typeCode(dlg, '123456');
      await within(dlg).findByText('Код знайдено');
      return dlg;
    })();
  }

  it('cannot be confirmed before the floors are loaded; shows the error with a retry', async () => {
    const dlg = await toDetailsWithFailingFloors();
    expect(await within(dlg).findByText('Не вдалося завантажити поверхи')).toBeTruthy();
    const confirm = within(dlg).getByRole('button', { name: 'Підключити' });
    expect(confirm.getAttribute('aria-disabled')).toBe('true');
    expect(within(dlg).getByRole('combobox').hasAttribute('disabled')).toBe(true);
    await userEvent.type(within(dlg).getByLabelText('Назва екрана'), 'Каса{Enter}');
    await userEvent.click(confirm);
    expect(pairs()).toHaveLength(0); // never silently "all floors"
  });

  it('the retry loads the floors, preselects the first one and unlocks the confirmation', async () => {
    const dlg = await toDetailsWithFailingFloors();
    await within(dlg).findByText('Не вдалося завантажити поверхи');
    delete api.fail['GET /api/floors?scope=all'];
    await userEvent.click(within(dlg).getByRole('button', { name: 'Спробувати ще раз' }));
    await waitFor(() =>
      expect((within(dlg).getByRole('combobox') as HTMLSelectElement).value).toBe('f1'),
    );
    expect(
      within(dlg).getByRole('button', { name: 'Підключити' }).getAttribute('aria-disabled'),
    ).toBe(null);
    await userEvent.type(within(dlg).getByLabelText('Назва екрана'), 'Каса{Enter}');
    await waitFor(() => expect(pairs()).toHaveLength(1));
    expect(pairs()[0]!.body).toEqual({ code: '123456', name: 'Каса', floorId: 'f1' });
  });

  it('after the retry the focus stays in the dialog (on the floor select) and the loaded floors are announced', async () => {
    const dlg = await toDetailsWithFailingFloors();
    await within(dlg).findByText('Не вдалося завантажити поверхи');
    delete api.fail['GET /api/floors?scope=all'];
    const retry = within(dlg).getByRole('button', { name: 'Спробувати ще раз' });
    retry.focus();
    await userEvent.click(retry);
    await waitFor(() => expect(document.activeElement).toBe(within(dlg).getByRole('combobox')));
    expect(dlg.contains(document.activeElement)).toBe(true);
    expect(within(dlg).getByText('Поверхи завантажено').closest('[role="status"]')).toBeTruthy();
  });

  it('the failed state does not claim to be loading and the confirm button says why it is disabled', async () => {
    const dlg = await toDetailsWithFailingFloors();
    await within(dlg).findByText('Не вдалося завантажити поверхи');
    expect(within(dlg).getByRole('option', { name: 'Поверхи недоступні' })).toBeTruthy();
    expect(within(dlg).queryByRole('option', { name: 'Завантажуємо поверхи…' })).toBeNull();
    const confirm = within(dlg).getByRole('button', { name: 'Підключити' });
    const reason = document.getElementById(confirm.getAttribute('aria-describedby') ?? 'none');
    expect(reason?.textContent).toBe('Не вдалося завантажити поверхи');
  });

  it('explains what "all floors" means', async () => {
    const dlg = await openDialog();
    await typeCode(dlg, '123456');
    await within(dlg).findByText('Код знайдено');
    await userEvent.selectOptions(within(dlg).getByRole('combobox'), 'Усі поверхи');
    expect(within(dlg).getByText(/показує всіх лікарів з колонкою «Пов\.»/)).toBeTruthy();
  });
});

describe('connect dialog: the plan limit', () => {
  it('shows the server message and stays open on the details step', async () => {
    const message = 'Ваш тариф дозволяє 3 екрани, зверніться до адміністратора платформи';
    api.fail['POST /api/screens/pair'] = () => json(409, errBody('limit_reached', message));
    const dlg = await openDialog();
    await typeCode(dlg, '123456');
    await within(dlg).findByText('Код знайдено');
    await userEvent.type(within(dlg).getByLabelText('Назва екрана'), 'Хол{Enter}');
    expect(await within(dlg).findByText(message)).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Підключення екрана' })).toBeTruthy();
    expect(pairs()).toHaveLength(1);
  });
});

describe('account limited to branches (КК-6)', () => {
  it('is not offered "all floors" when it pairs or edits a screen', async () => {
    api.allFloorsAllowed = false;
    const dlg = await openDialog();
    await typeCode(dlg, '123456');
    await within(dlg).findByLabelText('Назва екрана');
    await waitFor(() =>
      expect(
        within(dlg)
          .getAllByRole('option')
          .map((o) => o.textContent),
      ).toEqual(['Поверх 1, Перший', 'Поверх 2']),
    );
    await userEvent.click(within(dlg).getByRole('button', { name: 'Скасувати' }));
    await userEvent.click(screen.getByRole('button', { name: /^Перенести: Реєстратура/ }));
    const edit = screen.getByRole('group', { name: /Реєстратура/ });
    expect(within(edit).queryByRole('option', { name: 'Усі поверхи' })).toBeNull();
    expect(within(edit).getByRole('option', { name: 'Поверх 2' })).toBeTruthy();
  });
});

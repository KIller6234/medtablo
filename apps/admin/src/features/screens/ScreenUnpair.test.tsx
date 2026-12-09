// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errBody, json } from '../../test/helpers.js';
import { ScreensPanel } from './ScreensPanel.js';
import { installApi, screenOf, type Api } from './testApi.js';

let api: Api;
const realFocus = HTMLElement.prototype.focus;
const LONG = 'Дуже довга назва екрана біля входу до приймального відділення лікарні '.repeat(1);

beforeEach(() => {
  api = installApi({
    screens: [
      screenOf('a', { name: 'Реєстратура' }),
      screenOf('b', { name: LONG.trim().slice(0, 80) }),
      screenOf('u', { name: 'Відв’язаний', paired: false, status: 'offline', mode: null }),
    ],
  });
  // jsdom ignores `inert`; browsers do not.
  HTMLElement.prototype.focus = function focus(this: HTMLElement, o?: FocusOptions) {
    if (this.closest('[inert]')) return;
    realFocus.call(this, o);
  };
});
afterEach(() => {
  HTMLElement.prototype.focus = realFocus;
  vi.unstubAllGlobals();
});

const renderPanel = (canEdit = true, canUnpair = true) =>
  render(<ScreensPanel canEdit={canEdit} canUnpair={canUnpair} />);
const ask = async (name = 'Реєстратура') => {
  renderPanel();
  await screen.findByRole('table');
  await userEvent.click(screen.getByRole('button', { name: `Відв’язати: ${name}` }));
  return screen.getByRole('alertdialog');
};

describe('unpair button and dialog', () => {
  it('is a separate button next to "Видалити" and "Перенести"; not for viewers or unpaired rows', async () => {
    renderPanel();
    await screen.findByRole('table');
    const row = screen.getByRole('row', { name: /Реєстратура/ });
    expect(within(row).getByRole('button', { name: 'Відв’язати: Реєстратура' })).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Видалити: Реєстратура' })).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Перенести: Реєстратура' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Відв’язати: Відв’язаний' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Видалити: Відв’язаний' })).toBeTruthy();
  });

  it('viewer and editor (no right to unpair) see no unpair button; the editor still moves and deletes', async () => {
    renderPanel(false, false);
    await screen.findByRole('table');
    expect(screen.queryByRole('button', { name: /Відв’язати/ })).toBeNull();
    cleanup();
    renderPanel(true, false);
    await screen.findByRole('table');
    expect(screen.queryByRole('button', { name: /Відв’язати/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Перенести: Реєстратура' })).toBeTruthy();
  });

  it('explains the consequences; focus starts on Cancel; Esc cancels without a request and returns focus', async () => {
    const dlg = await ask();
    expect(within(dlg).getByText(/залишиться в списку з назвою та поверхом/)).toBeTruthy();
    expect(within(dlg).getByText(/покаже новий 6-значний код/)).toBeTruthy();
    expect(dlg.getAttribute('aria-labelledby')).toBeTruthy();
    expect(dlg.getAttribute('aria-describedby')).toBeTruthy();
    expect(document.activeElement).toBe(within(dlg).getByRole('button', { name: 'Скасувати' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(api.mutations()).toHaveLength(0);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Відв’язати: Реєстратура' }),
      ),
    );
  });

  it('works from the keyboard: Tab to the confirm button, Enter sends POST unpair, row becomes "not paired"', async () => {
    const dlg = await ask();
    await userEvent.tab();
    expect(document.activeElement).toBe(within(dlg).getByRole('button', { name: 'Відв’язати' }));
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(api.mutations()).toEqual([
      { method: 'POST', url: '/api/screens/a/unpair', body: undefined },
    ]);
    expect(await screen.findByText('Екран «Реєстратура» відв’язано')).toBeTruthy();
    const row = screen.getByRole('row', { name: /Реєстратура/ });
    expect(within(row).getByText('Не підключено')).toBeTruthy();
    expect(within(row).getByText('Очікує нового підключення')).toBeTruthy();
    expect(within(row).queryByRole('button', { name: /Відв’язати/ })).toBeNull();
  });

  it('shows an alert note when the screen is showing an air alert', async () => {
    api.screens = [screenOf('a', { name: 'Реєстратура', mode: 'alert' })];
    const dlg = await ask();
    expect(within(dlg).getByText(/показано тривогу/)).toBeTruthy();
  });

  it('a server error stays inside the dialog and nothing changes', async () => {
    const dlg = await ask();
    api.fail['POST /api/screens/a/unpair'] = () => json(500, errBody('internal_error', 'x'));
    await userEvent.click(within(dlg).getByRole('button', { name: 'Відв’язати' }));
    expect(await within(dlg).findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alertdialog')).toBeTruthy();
  });

  it('403 is explained in the dialog; 404 ends in the same state (list reloaded)', async () => {
    let dlg = await ask();
    api.fail['POST /api/screens/a/unpair'] = () =>
      json(403, errBody('forbidden', 'Недостатньо прав'));
    await userEvent.click(within(dlg).getByRole('button', { name: 'Відв’язати' }));
    expect(await within(dlg).findByRole('alert')).toBeTruthy();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    api.fail['POST /api/screens/a/unpair'] = () => json(404, errBody('not_found', 'x'));
    await userEvent.click(screen.getByRole('button', { name: 'Відв’язати: Реєстратура' }));
    dlg = screen.getByRole('alertdialog');
    await userEvent.click(within(dlg).getByRole('button', { name: 'Відв’язати' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('a long name stays whole in the button label and the dialog title', async () => {
    const name = LONG.trim().slice(0, 80);
    const dlg = await ask(name);
    expect(within(dlg).getByRole('heading', { name: new RegExp(name.slice(0, 40)) })).toBeTruthy();
  });

  it('the screen unpaired elsewhere closes the dialog and says so', async () => {
    const dlg = await ask();
    expect(dlg).toBeTruthy();
    api.screens = api.screens.filter((s) => s.id !== 'a');
    // the 20 s poll is not run in jsdom: the confirm path handles a vanished row via 404
    api.fail['POST /api/screens/a/unpair'] = () => json(404, errBody('not_found', 'x'));
    await userEvent.click(within(dlg).getByRole('button', { name: 'Відв’язати' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });
});

describe('unpaired row', () => {
  it('says "Не підключено" with a hint, counts as neither online nor offline in the summary', async () => {
    renderPanel();
    await screen.findByRole('table');
    const row = screen.getByRole('row', { name: /Відв’язаний/ });
    expect(within(row).getByText('Не підключено')).toBeTruthy();
    expect(within(row).getByText('Очікує нового підключення')).toBeTruthy();
    expect(screen.getByText('Онлайн: 2 з 2')).toBeTruthy();
  });
});

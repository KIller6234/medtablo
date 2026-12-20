// @vitest-environment jsdom
// Screen groups, the group filter, bulk actions and the device column (P3.8/P3.9).
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errBody, json } from '../../test/helpers.js';
import { ScreensPanel } from './ScreensPanel.js';
import { floorOf, installApi, screenOf, type Api } from './testApi.js';

let api: Api;
beforeEach(() => {
  api = installApi({
    floors: [floorOf('f1', 1), floorOf('f2', 2)],
    groups: [{ id: 'g1', name: 'Хол' }],
    screens: [
      screenOf('a', { name: 'Альфа', groupId: 'g1', client: 'android', appVersion: '0.2.0' }),
      screenOf('b', { name: 'Бета', floorId: 'f1' }),
    ],
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const open = async (props: { canEdit?: boolean; canUnpair?: boolean } = {}) => {
  render(<ScreensPanel canEdit={props.canEdit ?? true} canUnpair={props.canUnpair ?? true} />);
  await screen.findByRole('rowheader', { name: /Альфа/ });
  return userEvent.setup();
};
const pick = (name: string) => screen.getByRole('checkbox', { name: `Вибрати: ${name}` });
const bulkCalls = () => api.calls.filter((c) => c.url.startsWith('/api/screens/bulk/'));

describe('device column and group filter', () => {
  it('shows the platform, the APK version and the group of a screen', async () => {
    await open();
    const row = screen.getByRole('row', { name: /Альфа/ });
    expect(row.textContent).toContain('Android · APK 0.2.0');
    expect(row.textContent).toContain('Група: Хол');
  });

  it('filters by group and by "no group"; hidden screens leave the selection', async () => {
    const user = await open();
    await user.click(pick('Бета'));
    await screen.findByText('Вибрано: 1');
    await user.selectOptions(screen.getByLabelText('Показати групу'), 'g1');
    expect(screen.queryByRole('rowheader', { name: /Бета/ })).toBeNull();
    expect(screen.queryByText('Вибрано: 1')).toBeNull();
    await user.selectOptions(screen.getByLabelText('Показати групу'), 'Без групи');
    expect(screen.queryByRole('rowheader', { name: /Альфа/ })).toBeNull();
  });
});

describe('bulk actions', () => {
  it('selects all, moves to a floor and changes the group', async () => {
    const user = await open();
    await user.click(screen.getByRole('checkbox', { name: 'Вибрати всі' }));
    await user.selectOptions(screen.getByLabelText('Поверх для вибраних'), 'f2');
    await user.click(screen.getByRole('button', { name: 'Перенести вибрані' }));
    await waitFor(() => expect(bulkCalls()).toHaveLength(1));
    expect(bulkCalls()[0]).toMatchObject({
      url: '/api/screens/bulk/floor',
      body: { floorId: 'f2' },
    });
    expect((bulkCalls()[0]!.body as { ids: string[] }).ids.sort()).toEqual(['a', 'b']);
    await screen.findByText('Перенесено екранів: 2');

    await user.click(pick('Бета'));
    await user.selectOptions(screen.getByLabelText('Група для вибраних'), 'g1');
    await user.click(screen.getByRole('button', { name: 'Змінити групу' }));
    await waitFor(() => expect(bulkCalls()).toHaveLength(2));
    expect(bulkCalls()[1]!.body).toEqual({ ids: ['b'], groupId: 'g1' });
  });

  it('asks before unpairing; an editor has no such button', async () => {
    const user = await open();
    await user.click(pick('Альфа'));
    await user.click(screen.getByRole('button', { name: 'Відв’язати вибрані' }));
    const dialog = screen.getByRole('alertdialog');
    expect(bulkCalls()).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Відв’язати' }));
    await waitFor(() => expect(bulkCalls()[0]?.body).toEqual({ ids: ['a'] }));
  });

  it('an editor cannot unpair; a viewer has no selection', async () => {
    const user = await open({ canUnpair: false });
    await user.click(pick('Альфа'));
    expect(screen.queryByRole('button', { name: 'Відв’язати вибрані' })).toBeNull();
  });

  it('a viewer sees no checkboxes', async () => {
    api.canManageGroups = false;
    await open({ canEdit: false });
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Групи екранів' })).toBeNull();
  });

  it('keeps the selection and shows the server error', async () => {
    api.fail['POST /api/screens/bulk/group'] = () =>
      json(404, errBody('not_found', 'Екран не знайдено'));
    const user = await open();
    await user.click(pick('Альфа'));
    // Nothing chosen: nothing is sent.
    await user.click(screen.getByRole('button', { name: 'Змінити групу' }));
    await user.click(screen.getByRole('button', { name: 'Перенести вибрані' }));
    expect(bulkCalls()).toHaveLength(0);
    await user.selectOptions(screen.getByLabelText('Група для вибраних'), 'none');
    await user.click(screen.getByRole('button', { name: 'Змінити групу' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Екран не знайдено');
    expect((pick('Альфа') as HTMLInputElement).checked).toBe(true);
  });
});

describe('selection edge cases', () => {
  it('an editor without any group and without rights to manage them can select all', async () => {
    api.groups = [];
    api.canManageGroups = false;
    await open();
    expect(screen.getByRole('checkbox', { name: 'Вибрати всі' })).toBeTruthy();
  });

  it('"clear selection" leaves the focus on "select all"', async () => {
    const user = await open();
    await user.click(pick('Альфа'));
    await user.click(screen.getByRole('button', { name: 'Зняти вибір' }));
    expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: 'Вибрати всі' }));
  });

  it('a 404 reloads the list and keeps the message even if the selection is gone', async () => {
    const user = await open();
    await user.click(pick('Альфа'));
    api.fail['POST /api/screens/bulk/group'] = () => {
      api.screens = api.screens.filter((s) => s.id !== 'a'); // deleted by someone else
      return json(404, errBody('not_found', 'Екран не знайдено'));
    };
    await user.selectOptions(screen.getByLabelText('Група для вибраних'), 'none');
    await user.click(screen.getByRole('button', { name: 'Змінити групу' }));
    await waitFor(() => expect(screen.queryByRole('rowheader', { name: /Альфа/ })).toBeNull());
    expect(screen.getByRole('alert').textContent).toContain('Екран не знайдено');
  });

  it('deleting the filtered group shows every screen again', async () => {
    const user = await open();
    await user.selectOptions(screen.getByLabelText('Показати групу'), 'g1');
    api.groups = [...api.groups, { id: 'g2', name: 'Каса' }];
    await user.click(screen.getByRole('button', { name: 'Групи екранів' }));
    await user.click(screen.getByRole('button', { name: 'Видалити групу: Хол' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Видалити' }),
    );
    await screen.findByRole('rowheader', { name: /Бета/ });
    expect((screen.getByLabelText('Показати групу') as HTMLSelectElement).value).toBe('');
  });
});

describe('managing groups', () => {
  it('tells a branch-limited account why, not the floor hint', async () => {
    api.fail['POST /api/screen-groups'] = () =>
      json(403, errBody('branch_forbidden', 'Групи спільні для всього закладу'));
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Групи екранів' }));
    await user.type(screen.getByLabelText('Назва нової групи'), 'Х{Enter}');
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Групи спільні для всього закладу: ними керує користувач без обмеження філіями.',
    );
  });

  it('creates, renames and deletes with a confirmation', async () => {
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Групи екранів' }));
    await user.type(screen.getByLabelText('Назва нової групи'), 'Коридор{Enter}');
    await waitFor(() => expect(api.groups.map((g) => g.name)).toEqual(['Хол', 'Коридор']));

    const input = await screen.findByLabelText('Назва групи «Коридор»');
    await user.clear(input);
    await user.type(input, 'Каса{Enter}');
    await waitFor(() => expect(api.groups[1]!.name).toBe('Каса'));

    await user.click(await screen.findByRole('button', { name: 'Видалити групу: Хол' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Видалити' }),
    );
    await waitFor(() => expect(api.groups.map((g) => g.name)).toEqual(['Каса']));
  });
});

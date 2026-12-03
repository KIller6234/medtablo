// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TranslationsView } from '../../api/languages.js';
import { errBody, json } from '../../test/helpers.js';
import { FloorsEditor } from './FloorsEditor.js';
import { floorRow, installApi, type Api } from './testApi.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Host({ api, canEdit, canEditOrg }: { api: Api; canEdit: boolean; canEditOrg: boolean }) {
  const [view, setView] = useState<TranslationsView>({
    doctors: [],
    floors: api.floors,
    organization: api.org,
  });
  return (
    <FloorsEditor
      code="de"
      canEdit={canEdit}
      canEditOrg={canEditOrg}
      view={view}
      setView={setView}
      reload={async () => true}
      onDirty={() => undefined}
    />
  );
}

function setup(canEdit = true, canEditOrg = true) {
  const api = installApi({
    floors: [
      floorRow(
        'f1',
        1,
        { name: 'Перший поверх', shelter: 'Підвал\nліве крило' },
        { name: 'Erdgeschoss' },
      ),
      floorRow('f2', 2, { name: 'Другий', shelter: '' }),
    ],
    org: { base: { name: 'Дитяча поліклініка', subtitle: 'Розклад прийому' }, own: {} },
  });
  render(<Host api={api} canEdit={canEdit} canEditOrg={canEditOrg} />);
  return api;
}

const save = () => screen.getByRole('button', { name: /^Зберегти/ });

describe('FloorsEditor', () => {
  it('shows organization, floors and shelters with Ukrainian sources', () => {
    setup();
    expect(screen.getByRole('region', { name: 'Назва закладу' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: 'Назва закладу' })).toBeTruthy();
    expect(screen.getByText('Дитяча поліклініка').getAttribute('lang')).toBe('uk');
    expect(
      (screen.getByRole('textbox', { name: /^Назва поверху Поверх 1/ }) as HTMLInputElement).value,
    ).toBe('Erdgeschoss');
    const shelter = screen.getByRole('textbox', { name: /^Укриття \(адреса\) Поверх 1/ });
    expect(shelter.tagName).toBe('TEXTAREA');
    // a floor without a shelter text has no shelter field
    expect(screen.queryByRole('textbox', { name: /^Укриття \(адреса\) Поверх 2/ })).toBeNull();
  });

  it('sends floors and the organization in one request, only changed fields', async () => {
    const api = setup();
    const user = userEvent.setup();
    await user.type(screen.getByRole('textbox', { name: /^Назва закладу$/ }), 'Kinderklinik');
    await user.type(
      screen.getByRole('textbox', { name: /^Укриття \(адреса\) Поверх 1/ }),
      'Keller',
    );
    await user.type(screen.getByRole('textbox', { name: /^Назва поверху Поверх 2/ }), 'Zweiter');
    expect(save().textContent).toBe('Зберегти (змін: 3)');
    await user.click(save());
    await waitFor(() =>
      expect(api.mutations()).toEqual([
        {
          method: 'PATCH',
          url: '/api/languages/de/translations',
          body: {
            floors: [
              { id: 'f1', shelter: 'Keller' },
              { id: 'f2', name: 'Zweiter' },
            ],
            organization: { name: 'Kinderklinik' },
          },
        },
      ]),
    );
    expect(await screen.findByText(/Збережено\. Змінено записів: 3/)).toBeTruthy();
  });

  it('a shelter allows line breaks but not more than six lines', async () => {
    const api = setup();
    const user = userEvent.setup();
    const shelter = screen.getByRole('textbox', { name: /^Укриття \(адреса\) Поверх 1/ });
    await user.type(shelter, 'a\nb\nc\nd\ne\nf');
    expect(screen.queryByText('Не більше 6 рядків.')).toBeNull();
    await user.type(shelter, '\ng');
    await user.click(save());
    expect(await screen.findByText('Не більше 6 рядків.')).toBeTruthy();
    expect(document.activeElement).toBe(shelter);
    expect(shelter.getAttribute('aria-invalid')).toBe('true');
    expect(api.mutations()).toEqual([]);
  });

  it('the editor role: floors editable, organization name read-only and never sent', async () => {
    const api = setup(true, false);
    const user = userEvent.setup();
    expect(screen.queryByRole('textbox', { name: /^Назва закладу$/ })).toBeNull();
    expect(screen.getByText('Назву закладу перекладає лише адміністратор.')).toBeTruthy();
    await user.type(screen.getByRole('textbox', { name: /^Назва поверху Поверх 2/ }), 'Zweiter');
    await user.click(save());
    await waitFor(() =>
      expect(api.mutations()[0]?.body).toEqual({ floors: [{ id: 'f2', name: 'Zweiter' }] }),
    );
  });

  it('the viewer: everything read-only, no save bar', () => {
    setup(false, false);
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /^Зберегти/ })).toBeNull();
    expect(screen.getByText('Erdgeschoss').getAttribute('lang')).toBe('de');
  });

  it('shows the server refusal and keeps the drafts (403 for a non-admin organization write)', async () => {
    const api = setup();
    const user = userEvent.setup();
    api.fail['PATCH /api/languages/de/translations'] = () => json(403, errBody('forbidden', 'x'));
    await user.type(screen.getByRole('textbox', { name: /^Назва закладу$/ }), 'K');
    await user.click(save());
    expect((await screen.findByRole('alert')).textContent).toContain('Недостатньо прав');
    expect(
      (screen.getByRole('textbox', { name: /^Назва закладу$/ }) as HTMLInputElement).value,
    ).toBe('K');
  });

  it('Esc in the shelter textarea leaves for the tab panel like every other field', async () => {
    cleanup();
    const api = installApi({ floors: [floorRow('f1', 1, { name: 'Перший', shelter: 'Підвал' })] });
    render(
      <div role="tabpanel" tabIndex={-1} aria-label="p">
        <Host api={api} canEdit canEditOrg />
      </div>,
    );
    const shelter = screen.getByRole('textbox', { name: /^Укриття \(адреса\) Поверх 1/ });
    shelter.focus();
    await userEvent.setup().keyboard('{Escape}');
    expect(document.activeElement).toBe(screen.getByRole('tabpanel'));
  });

  it('keeps edits typed while a save was in flight', async () => {
    const api = setup();
    let release!: () => void;
    api.gate['PATCH /api/languages/de/translations'] = new Promise<void>((r) => (release = r));
    const user = userEvent.setup();
    await user.type(screen.getByRole('textbox', { name: /^Назва поверху Поверх 2/ }), 'Zwei');
    await user.click(save());
    await waitFor(() => expect(api.mutations()).toHaveLength(1));
    await user.type(screen.getByRole('textbox', { name: /^Назва закладу$/ }), 'K');
    release();
    expect(await screen.findByText(/Змінено записів: 1/)).toBeTruthy();
    expect(
      (screen.getByRole('textbox', { name: /^Назва закладу$/ }) as HTMLInputElement).value,
    ).toBe('K');
    expect(save().textContent).toBe('Зберегти (змін: 1)');
  });

  it('has no duplicate ids', () => {
    setup();
    const ids = [...document.querySelectorAll('[id]')].map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

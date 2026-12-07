// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DoctorRow, TranslationsView } from '../../api/languages.js';
import { DoctorsEditor } from './DoctorsEditor.js';
import { doctorRow, installApi } from './testApi.js';
import { TranslitButton } from './TranslitButton.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const DOCS: DoctorRow[] = [
  doctorRow('d1', 1, { spec: 'Терапевт', name: 'Уварова Оксана Олексіївна', note: 'Перерва' }),
  doctorRow('d2', 1, { spec: 'Хірург', name: 'Згурський Юрій' }),
  doctorRow('d3', 2, { spec: 'Окуліст', name: 'Щербина Олександр' }, { name: 'Sherbina' }),
  doctorRow('d4', null, { spec: 'Лор', name: 'Калиничев Ігор' }),
];

function Host({ docs, canEdit = true }: { docs: DoctorRow[]; canEdit?: boolean }) {
  const [view, setView] = useState<TranslationsView>({
    doctors: docs,
    floors: [],
    organization: { base: { name: '', subtitle: '' }, own: {} },
  });
  return (
    <DoctorsEditor
      code="en"
      canEdit={canEdit}
      view={view}
      setView={setView}
      reload={async () => true}
      onDirty={() => undefined}
      toolbarExtras={(api) => <TranslitButton {...api} />}
    />
  );
}

const name = (doctor: string) =>
  screen.getByRole('textbox', { name: new RegExp(`^ПІБ ${doctor}`) }) as HTMLInputElement;
const button = () => screen.getByRole('button', { name: 'Транслітерувати всіх' });

function setup(docs = DOCS, canEdit = true) {
  const api = installApi({ doctors: docs.map((d) => ({ ...d, own: { ...d.own } })) });
  render(<Host docs={api.doctors} canEdit={canEdit} />);
  return api;
}

describe('TranslitButton', () => {
  it('asks with the count, fills only empty names, reports, saves nothing', async () => {
    const api = setup();
    const user = userEvent.setup();
    await user.click(button());
    expect(screen.getByText(/Буде заповнено 3 з 4/)).toBeTruthy();
    expect(document.activeElement?.textContent).toBe('Заповнити');
    await user.click(screen.getByRole('button', { name: 'Заповнити' }));
    expect(name('Уварова').value).toBe('Uvarova Oksana Oleksiivna');
    expect(name('Згурський').value).toBe('Zghurskyi Yurii');
    expect(name('Калиничев').value).toBe('Kalynychev Ihor');
    expect(name('Щербина').value).toBe('Sherbina'); // an existing translation is never touched
    expect(
      screen.getByText('Заповнено 3, пропущено 1. Перегляньте й натисніть «Зберегти».'),
    ).toBeTruthy();
    expect(document.activeElement).toBe(button());
    expect(api.mutations()).toEqual([]);
    // spec and note were not touched
    expect(
      (screen.getByRole('textbox', { name: /^Спеціальність Уварова/ }) as HTMLInputElement).value,
    ).toBe('');
    expect(
      (screen.getByRole('textbox', { name: /^Примітка Уварова/ }) as HTMLInputElement).value,
    ).toBe('');
  });

  it('what is saved is exactly the filled names', async () => {
    const api = setup();
    const user = userEvent.setup();
    await user.click(button());
    await user.click(screen.getByRole('button', { name: 'Заповнити' }));
    await user.click(screen.getByRole('button', { name: /^Зберегти/ }));
    await waitFor(() =>
      expect(api.mutations()[0]?.body).toEqual({
        doctors: [
          { id: 'd1', name: 'Uvarova Oksana Oleksiivna' },
          { id: 'd2', name: 'Zghurskyi Yurii' },
          { id: 'd4', name: 'Kalynychev Ihor' },
        ],
      }),
    );
  });

  it('does not overwrite text the user has typed (a draft) and does not count it', async () => {
    setup();
    const user = userEvent.setup();
    await user.type(name('Згурський'), 'Zgurskyi');
    await user.click(button());
    expect(screen.getByText(/Буде заповнено 2 з 4/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Заповнити' }));
    expect(name('Згурський').value).toBe('Zgurskyi');
  });

  it('cancel and Escape close the question without filling', async () => {
    setup();
    const user = userEvent.setup();
    await user.click(button());
    await user.click(screen.getByRole('button', { name: 'Скасувати' }));
    expect(name('Уварова').value).toBe('');
    expect(document.activeElement).toBe(button());
    await user.click(button());
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('button', { name: 'Заповнити' })).toBeNull();
    expect(name('Уварова').value).toBe('');
  });

  it('is unavailable, with the reason, when every name is translated', async () => {
    setup([doctorRow('d1', 1, { spec: 'Терапевт', name: 'Іваненко' }, { name: 'Ivanenko' })]);
    const user = userEvent.setup();
    expect(button().getAttribute('aria-disabled')).toBe('true');
    expect(button().getAttribute('aria-describedby')).toBeTruthy();
    expect(screen.getByText('Нічого заповнювати: усі ПІБ уже мають переклад.')).toBeTruthy();
    await user.click(button());
    expect(screen.queryByRole('button', { name: 'Заповнити' })).toBeNull();
  });

  it('is absent for a read-only user', () => {
    setup(DOCS, false);
    expect(screen.queryByRole('button', { name: 'Транслітерувати всіх' })).toBeNull();
  });

  it('works by keyboard alone', async () => {
    setup();
    const user = userEvent.setup();
    button().focus();
    await user.keyboard('{Enter}');
    await user.keyboard('{Enter}'); // focus moved to "Заповнити"
    expect(name('Уварова').value).toBe('Uvarova Oksana Oleksiivna');
  });

  it('the question and the fill use one rule: an empty Latin form is not counted', async () => {
    setup([
      doctorRow('d1', 1, { spec: 'Терапевт', name: 'Іваненко' }),
      doctorRow('d2', 1, { spec: 'Хірург', name: 'ьъ' }),
    ]);
    const user = userEvent.setup();
    await user.click(button());
    expect(screen.getByText(/Буде заповнено 1 з 2/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Заповнити' }));
    expect(screen.getByText(/Заповнено 1, пропущено 1\. /)).toBeTruthy();
    expect(button().getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByText(/транслітерація порожня або довша/)).toBeTruthy();
  });

  it('skips a name whose Latin form is over the limit, never cuts it, and says so', async () => {
    const long = 'Щ'.repeat(60); // 240 Latin letters, the field holds 160
    const api = setup([
      doctorRow('d1', 1, { spec: 'Терапевт', name: 'Іваненко' }),
      doctorRow('d2', 1, { spec: 'Хірург', name: long }),
    ]);
    const user = userEvent.setup();
    await user.click(button());
    expect(screen.getByText(/Буде заповнено 1 з 2/)).toBeTruthy();
    expect(screen.getByText(/Задовгих для поля, їх буде пропущено: 1/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Заповнити' }));
    expect(screen.getByText(/Заповнено 1, пропущено 1, з них задовгих: 1/)).toBeTruthy();
    expect((screen.getByRole('textbox', { name: /^ПІБ Іваненко/ }) as HTMLInputElement).value).toBe(
      'Ivanenko',
    );
    expect(
      (screen.getByRole('textbox', { name: new RegExp(`^ПІБ ${long}`) }) as HTMLInputElement).value,
    ).toBe('');
    await user.click(screen.getByRole('button', { name: /^Зберегти/ }));
    await waitFor(() =>
      expect(api.mutations()[0]?.body).toEqual({ doctors: [{ id: 'd1', name: 'Ivanenko' }] }),
    );
  });

  it('the confirmation text is the description of the focused "Заповнити"', async () => {
    setup();
    const user = userEvent.setup();
    await user.click(button());
    const apply = screen.getByRole('button', { name: 'Заповнити' });
    const id = apply.getAttribute('aria-describedby')!;
    expect(document.activeElement).toBe(apply);
    expect(document.getElementById(id)?.textContent).toMatch(/Буде заповнено 3 з 4/);
  });
});

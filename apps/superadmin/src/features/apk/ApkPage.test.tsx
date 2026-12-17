// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { json, mockApi } from '../../test/helpers.js';
import { ApkPage } from './ApkPage.js';

const release = (over: Record<string, unknown> = {}) => ({
  id: 'r1',
  versionName: '1.2.0',
  versionCode: 12,
  sha256: 'a'.repeat(64),
  sizeBytes: 5_242_880,
  mandatory: false,
  rolloutPercent: 25,
  notes: 'Нова версія',
  publishedAt: '2026-12-09T10:00:00.000Z',
  revokedAt: null,
  ...over,
});
const list = (canEdit: boolean, items: unknown[] = [release()], enabled = true) => ({
  'GET /api/platform/apk/releases': () => json(200, { canEdit, enabled, items }),
});

afterEach(() => vi.unstubAllGlobals());

describe('apk releases', () => {
  it('shows version, size, rollout and status of each release', async () => {
    mockApi(
      list(true, [
        release(),
        release({
          id: 'r2',
          versionName: '1.1.0',
          versionCode: 11,
          revokedAt: '2026-12-09T12:00:00.000Z',
        }),
      ]),
    );
    render(<ApkPage />);
    const table = await screen.findByRole('table');
    expect(within(table).getByText('1.2.0')).toBeTruthy();
    expect(within(table).getAllByText('5,0 МБ')).toHaveLength(2);
    expect(within(table).getAllByText('25%').length).toBeGreaterThan(0);
    expect(within(table).getByText('Відкликано')).toBeTruthy();
  });

  it('shows an empty state', async () => {
    mockApi(list(true, []));
    render(<ApkPage />);
    expect(await screen.findByText('Релізів ще немає.')).toBeTruthy();
  });

  it('hides publishing and row actions from a manager', async () => {
    mockApi(list(false));
    render(<ApkPage />);
    await screen.findByRole('table');
    expect(screen.queryByRole('button', { name: 'Опублікувати' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Відкликати 1.2.0' })).toBeNull();
  });

  it('says the storage is off and offers no upload', async () => {
    mockApi(list(true, [], false));
    render(<ApkPage />);
    expect(await screen.findByText(/Сховище APK не налаштоване/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Опублікувати' })).toBeNull();
  });

  it('revokes with a reason', async () => {
    const calls: string[] = [];
    mockApi({
      ...list(true),
      'POST /api/platform/apk/releases/r1/revoke': () => {
        calls.push('revoke');
        return json(200, release({ revokedAt: '2026-12-10T10:00:00.000Z' }));
      },
    });
    render(<ApkPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Відкликати 1.2.0' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByRole('textbox'), 'Збій оновлення');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Відкликати' }));
    await waitFor(() => expect(calls).toEqual(['revoke']));
  });

  it('refuses to publish without a file', async () => {
    mockApi(list(true, []));
    render(<ApkPage />);
    await screen.findByRole('form', { name: 'Новий реліз' });
    await userEvent.click(screen.getByRole('button', { name: 'Опублікувати' }));
    expect(await screen.findByText('Оберіть файл APK.')).toBeTruthy();
  });

  it('has its own button for the file and shows the chosen name', async () => {
    mockApi(list(true, []));
    render(<ApkPage />);
    const form = await screen.findByRole('form', { name: 'Новий реліз' });
    expect(within(form).getByText('Файл не обрано')).toBeTruthy();
    const input = within(form).getByLabelText('Файл APK');
    const button = within(form).getByText('Обрати файл');
    expect(button.tagName).toBe('LABEL');
    expect(button.getAttribute('for')).toBe(input.id);
    await userEvent.upload(input, new File([new Uint8Array(2048)], 'medtablo-1.3.0.apk'));
    expect(within(form).getByText(/medtablo-1\.3\.0\.apk/)).toBeTruthy();
    expect(within(form).queryByText('Файл не обрано')).toBeNull();
  });

  it('keeps the live region for the result in the form before the first publication', async () => {
    mockApi(list(true, []));
    render(<ApkPage />);
    const form = await screen.findByRole('form', { name: 'Новий реліз' });
    const live = within(form)
      .getAllByRole('status')
      .find((el) => el.textContent === '');
    expect(live).toBeTruthy();
  });

  it('sends the metadata in a header, not in the address', async () => {
    const seen: { url: string; meta: string | null }[] = [];
    mockApi({
      ...list(true, [release({ versionCode: 12 })]),
    });
    const base = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        seen.push({ url, meta: new Headers(init.headers).get('x-apk-meta') });
        return json(201, release({ id: 'r9', versionCode: 13 }));
      }
      return base(url, init);
    });
    render(<ApkPage />);
    await screen.findByRole('form', { name: 'Новий реліз' });
    await fill(13);
    await userEvent.click(screen.getByRole('button', { name: 'Опублікувати' }));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]!.url).toBe('/api/platform/apk/releases');
    const decoded = JSON.parse(
      Buffer.from(seen[0]!.meta ?? '', 'base64url').toString('utf8'),
    ) as Record<string, unknown>;
    expect(decoded).toMatchObject({ versionCode: 13, versionName: '1.3.0', reason: 'Тест' });
  });

  it('asks for a confirmation when the version code jumps far above the last one', async () => {
    let posts = 0;
    mockApi({
      ...list(true, [release({ versionCode: 12 })]),
      'POST /api/platform/apk/releases': () => {
        posts += 1;
        return json(201, release({ id: 'r9', versionCode: 2_000_000_000 }));
      },
    });
    render(<ApkPage />);
    await screen.findByRole('form', { name: 'Новий реліз' });
    expect(screen.getByText('Останній опублікований код версії: 12')).toBeTruthy();
    await fill(2_000_000_000);
    await userEvent.click(screen.getByRole('button', { name: 'Опублікувати' }));
    expect(await screen.findByText(/набагато більший за попередній/)).toBeTruthy();
    expect(posts).toBe(0);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Так, цей код версії правильний' }));
    await userEvent.click(screen.getByRole('button', { name: 'Опублікувати' }));
    await waitFor(() => expect(posts).toBe(1));
  });

  it('does not ask when the code grows normally', async () => {
    let posts = 0;
    mockApi({
      ...list(true, [release({ versionCode: 26_121_019 })]),
      'POST /api/platform/apk/releases': () => {
        posts += 1;
        return json(201, release({ id: 'r9', versionCode: 27_010_100 }));
      },
    });
    render(<ApkPage />);
    await screen.findByRole('form', { name: 'Новий реліз' });
    await fill(27_010_100);
    await userEvent.click(screen.getByRole('button', { name: 'Опублікувати' }));
    await waitFor(() => expect(posts).toBe(1));
  });
});

async function fill(code: number) {
  const file = new File([new Uint8Array([1, 2, 3])], 'a.apk');
  await userEvent.upload(screen.getByLabelText('Файл APK'), file);
  await userEvent.type(screen.getByLabelText('Назва версії'), '1.3.0');
  await userEvent.type(
    screen.getByLabelText('Код версії (число, більший за попередній)'),
    String(code),
  );
  await userEvent.type(screen.getByLabelText('Причина'), 'Тест');
}

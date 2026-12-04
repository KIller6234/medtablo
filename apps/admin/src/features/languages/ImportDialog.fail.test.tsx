// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ImportDialog } from './ImportDialog.js';

// The zip code is a lazy chunk: it can fail to load (offline) or throw. The dialog must not hang.
vi.mock('./localeZip.js', () => ({
  readLocaleZip: () => {
    throw new Error('chunk failed');
  },
}));

afterEach(cleanup);

describe('ImportDialog when the zip code fails', () => {
  it('shows a plain message and lets the user try again (never stays "reading")', async () => {
    render(<ImportDialog onClose={() => undefined} onDone={() => undefined} />);
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await userEvent.setup().upload(input, new File([new Uint8Array(30)], 'x.zip'));
    expect((await screen.findByRole('alert')).textContent).toBe('Не вдалося прочитати файл');
    await waitFor(() => expect(input.disabled).toBe(false));
    expect(screen.queryByText('Читаємо архів…')).toBeNull();
  });
});

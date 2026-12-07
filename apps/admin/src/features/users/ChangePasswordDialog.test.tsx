// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errBody, json } from '../../test/helpers.js';
import { ChangePasswordDialog } from './ChangePasswordDialog.js';

afterEach(() => vi.unstubAllGlobals());

async function fill(current: string, next: string) {
  const ue = userEvent.setup();
  await ue.type(screen.getByLabelText('Поточний пароль'), current);
  await ue.type(screen.getByLabelText('Новий пароль'), next);
  await ue.type(screen.getByLabelText('Новий пароль ще раз'), next);
  await ue.click(screen.getByRole('button', { name: 'Зберегти пароль' }));
}

describe('ChangePasswordDialog', () => {
  it('sends the current and the new password and reports success', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    const done = vi.fn();
    render(<ChangePasswordDialog onClose={() => {}} onDone={done} />);
    await fill('old-password-123', 'new-password-456');
    expect(done).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/account/password');
    expect(JSON.parse(init.body as string)).toEqual({
      currentPassword: 'old-password-123',
      newPassword: 'new-password-456',
    });
  });

  it('shows a wrong current password and stays open', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json(400, errBody('wrong_password', 'Поточний пароль невірний'))),
    );
    const done = vi.fn();
    render(<ChangePasswordDialog onClose={() => {}} onDone={done} />);
    await fill('bad-password-123', 'new-password-456');
    expect(await screen.findByText('Поточний пароль невірний')).toBeTruthy();
    expect(done).not.toHaveBeenCalled();
  });
});

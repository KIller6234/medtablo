// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EMAIL_NOT_VERIFIED_EVENT } from '../../api/emailVerificationEvent.js';
import { request } from '../../api/client.js';
import { errBody, json, mockApi } from '../../test/helpers.js';
import { EmailNotVerifiedNotice } from './EmailNotVerifiedNotice.js';
import { VerifyEmailPage } from './VerifyEmailPage.js';

const TOKEN = 'V'.repeat(43);
const CONFIRM = 'POST /api/auth/email-verification/confirm';
const RESEND = 'POST /api/account/email-verification/resend';

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('the api client', () => {
  it('turns 403 email_not_verified into one message and tells the notice', async () => {
    mockApi({ 'GET /api/floors': () => json(403, errBody('email_not_verified', 'x')) });
    const heard = vi.fn();
    window.addEventListener(EMAIL_NOT_VERIFIED_EVENT, heard);
    await expect(request('GET', '/api/floors')).rejects.toMatchObject({
      status: 403,
      code: 'email_not_verified',
      message: 'Підтвердіть пошту: відкрийте посилання з листа',
    });
    window.removeEventListener(EMAIL_NOT_VERIFIED_EVENT, heard);
    expect(heard).toHaveBeenCalledOnce();
  });
});

describe('EmailNotVerifiedNotice', () => {
  const raise = () => act(() => void window.dispatchEvent(new Event(EMAIL_NOT_VERIFIED_EVENT)));

  it('is hidden until the server refuses, then offers a new mail', async () => {
    const fn = mockApi({ [RESEND]: () => new Response(null, { status: 204 }) });
    render(<EmailNotVerifiedNotice />);
    expect(screen.queryByRole('alert')).toBeNull();
    raise();
    expect(await screen.findByRole('heading', { name: 'Підтвердіть пошту' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Надіслати лист ще раз' }));
    expect((await screen.findByRole('status')).textContent).toBe('Лист надіслано. Перевірте пошту');
    expect(fn).toHaveBeenCalledOnce();
  });

  it('says plainly when the mail could not be sent', async () => {
    mockApi({ [RESEND]: () => json(502, errBody('mail_failed', 'x')) });
    render(<EmailNotVerifiedNotice />);
    raise();
    await userEvent.click(await screen.findByRole('button', { name: 'Надіслати лист ще раз' }));
    expect(await screen.findByText(/Пошту зараз не вдалося надіслати/)).toBeTruthy();
  });

  it('says that nothing was sent when the daily ceiling is reached', async () => {
    mockApi({ [RESEND]: () => json(429, errBody('mail_daily_limit', 'x')) });
    render(<EmailNotVerifiedNotice />);
    raise();
    await userEvent.click(await screen.findByRole('button', { name: 'Надіслати лист ще раз' }));
    expect(await screen.findByText(/Добовий ліміт листів вичерпано/)).toBeTruthy();
    expect(screen.queryByText(/Лист уже надіслано/)).toBeNull();
  });

  it('explains a too frequent request and a missing address', async () => {
    let answer = errBody('too_soon', 'x');
    let status = 429;
    mockApi({ [RESEND]: () => json(status, answer) });
    render(<EmailNotVerifiedNotice />);
    raise();
    await userEvent.click(await screen.findByRole('button', { name: 'Надіслати лист ще раз' }));
    expect((await screen.findByText(/зачекайте хвилину/)).textContent).toContain(
      'Лист уже надіслано',
    );
    answer = errBody('no_email', 'x');
    status = 409;
    await userEvent.click(screen.getByRole('button', { name: 'Надіслати лист ще раз' }));
    expect(await screen.findByText(/немає пошти/)).toBeTruthy();
  });
});

describe('VerifyEmailPage', () => {
  const open = (token: string | null = TOKEN) => {
    window.history.replaceState(
      null,
      '',
      `/organization/verify-email${token ? `#token=${token}` : ''}`,
    );
    return render(<VerifyEmailPage home="/organization/" />);
  };

  it('is one live region all the time: status while working, alert for a failed link', async () => {
    mockApi({ [CONFIRM]: () => new Promise<Response>(() => undefined) });
    const { unmount } = open();
    expect((await screen.findByRole('status')).textContent).toContain('Підтверджуємо');
    unmount();
    mockApi({ [CONFIRM]: () => json(400, errBody('invalid_verification_link', 'x')) });
    open();
    expect((await screen.findByRole('alert')).textContent).toMatch(/недійсне, прострочене/);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('sends the token once, removes it from the address and says it is done', async () => {
    const fn = mockApi({ [CONFIRM]: () => new Response(null, { status: 204 }) });
    open();
    expect(window.location.hash).toBe('');
    expect((await screen.findByRole('status')).textContent).toContain('Пошту підтверджено');
    expect(fn).toHaveBeenCalledOnce();
    expect(JSON.parse((fn.mock.calls[0]![1] as RequestInit).body as string)).toEqual({
      token: TOKEN,
    });
  });

  it('shows the same text for an old link and for a page without a token, and sends nothing', async () => {
    const fn = mockApi({ [CONFIRM]: () => json(400, errBody('invalid_verification_link', 'x')) });
    const { unmount } = open();
    expect(await screen.findByText(/недійсне, прострочене/)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toMatch(/недійсне, прострочене/);
    unmount();
    fn.mockClear();
    open(null);
    expect(await screen.findByText(/недійсне, прострочене/)).toBeTruthy();
    expect(fn).not.toHaveBeenCalled();
  });
});

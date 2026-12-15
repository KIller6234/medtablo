import { request } from './client.js';

/** The link of the mail (public: it may be opened on another device, so no session is needed). */
export const confirmEmail = (token: string): Promise<undefined> =>
  request('POST', '/api/auth/email-verification/confirm', { body: { token }, quiet401: true });

/** A new mail to the own address of the signed-in user. */
export const resendEmailVerification = (): Promise<undefined> =>
  request('POST', '/api/account/email-verification/resend');

import type { InvitationAccept, PasswordResetConfirm } from '@medtablo/shared';
import { request } from './client.js';

// Public routes (no session): `quiet401` keeps a refusal from being read as "session expired".
export const acceptInvitation = (body: InvitationAccept): Promise<undefined> =>
  request('POST', '/api/auth/invitations/accept', { body, quiet401: true });

export const requestPasswordReset = (identifier: string): Promise<undefined> =>
  request('POST', '/api/auth/password-reset/request', { body: { identifier }, quiet401: true });

export const confirmPasswordReset = (body: PasswordResetConfirm): Promise<undefined> =>
  request('POST', '/api/auth/password-reset/confirm', { body, quiet401: true });

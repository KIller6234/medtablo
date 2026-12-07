import { newPasswordSchema } from '@medtablo/shared';
import { ApiError } from '../../api/errors.js';
import { t } from '../../i18n/uk.js';

/** Quick answer before the request; the server checks the same rules again. */
export function passwordProblem(password: string, repeat: string, login: string): string | null {
  if (!newPasswordSchema.safeParse(password).success) return t('users.passwordRule');
  if (password.toLowerCase() === login.trim().toLowerCase()) return t('users.passwordIsLogin');
  if (password !== repeat) return t('users.passwordMismatch');
  return null;
}

export const messageOf = (err: unknown): string =>
  err instanceof ApiError ? err.message : t('common.error');

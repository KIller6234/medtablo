export {
  ConsoleTransport,
  createMailTransport,
  isRecipientRefused,
  MailDeliveryError,
  maskEmail,
  SmtpTransport,
  type MailKind,
  type MailMessage,
  type MailRetry,
  type MailTransport,
} from './transport.js';
export { isConsoleTransport, ReloadableMailTransport, retireTransport } from './reloadable.js';
export { createRetryingTransport, type RetryingTransport } from './queue.js';
export {
  accessExpiryMail,
  accessStatusMail,
  EMAIL_VERIFY_TTL_MS,
  emailVerificationMail,
  invitationMail,
  offlineScreensMail,
  oneLine,
  onlineScreensMail,
  passwordResetMail,
  platformSetupMail,
  platformSettingsChangedMail,
  RESET_TTL_MS,
  supportReplyMail,
  type ScreenLine,
} from './templates.js';

/**
 * Link of a one-time page of the cabinet: PUBLIC_URL + CABINET_BASE_PATH (ADR 0018, 0027); relative
 * without PUBLIC_URL. The token is in the fragment: it is never sent to a server, a proxy log or a
 * Referer. With SameSite=Strict the first load from a letter carries no cookie; the page needs none.
 */
export function cabinetLink(
  config: { publicUrl: string | undefined; cabinetBasePath: string },
  page: string,
  token: string,
): string {
  return `${config.publicUrl ?? ''}${config.cabinetBasePath}/${page}#token=${encodeURIComponent(token)}`;
}
export { customizeMail, expiresText, type MailSupport, type MailVars } from './custom.js';

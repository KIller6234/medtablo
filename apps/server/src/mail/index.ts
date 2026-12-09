export {
  ConsoleTransport,
  createMailTransport,
  maskEmail,
  SmtpTransport,
  type MailKind,
  type MailMessage,
  type MailTransport,
} from './transport.js';
export { invitationMail, oneLine, passwordResetMail, RESET_TTL_MS } from './templates.js';

/**
 * Link of a one-time page of the cabinet: PUBLIC_URL + /admin (ADR 0018); relative without it. The
 * token is in the fragment: it is never sent to a server, a proxy log or a Referer.
 */
export function cabinetLink(publicUrl: string | undefined, page: string, token: string): string {
  return `${publicUrl ?? ''}/admin/${page}#token=${encodeURIComponent(token)}`;
}

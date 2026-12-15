// Outgoing mail (ADR 0022). A transport only delivers; the text of a mail is built in templates.ts.
import type { FastifyBaseLogger } from 'fastify';
import type { Config, SmtpConfig } from '../config.js';

export type MailKind = 'invitation' | 'password_reset' | 'email_verification';

export interface MailMessage {
  to: string;
  subject: string;
  /** Plain text. It carries a one-time link: it is never logged in production. */
  text: string;
  kind: MailKind;
}

export interface MailTransport {
  send(message: MailMessage): Promise<void>;
}

type Log = Pick<FastifyBaseLogger, 'info' | 'warn' | 'error'>;

const OUTBOX_MAX = 100;

/** `a***@domain`: enough for the journal and the logs, not enough to reuse the address. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 1) return '***';
  return `${email.slice(0, 1)}***${email.slice(at)}`;
}

/**
 * Used when SMTP is not configured. Outside production it keeps the last mails (tests read the link
 * there) and prints the mail to the log, so a developer can follow the link. In production it
 * sends nothing, prints only that a mail was skipped (no address, no text, no link) and FAILS, so
 * that nobody is told "sent" about a mail that went nowhere.
 */
export class ConsoleTransport implements MailTransport {
  readonly outbox: MailMessage[] = [];

  constructor(private readonly opts: { isProduction: boolean; log: Log }) {}

  async send(message: MailMessage): Promise<void> {
    if (this.opts.isProduction) {
      this.opts.log.warn({ kind: message.kind }, 'mail not sent: SMTP is not configured');
      throw new Error('SMTP is not configured: the mail was not sent');
    }
    this.outbox.push(message);
    if (this.outbox.length > OUTBOX_MAX) this.outbox.shift();
    this.opts.log.info(
      { kind: message.kind, to: message.to, subject: message.subject },
      `mail (development, not sent)\n${message.text}`,
    );
  }
}

/**
 * Placeholder until the mail server of the customer is known (D4): it exists so that the switch by
 * the SMTP_* variables is real, and it refuses to pretend a mail was delivered.
 */
export class SmtpTransport implements MailTransport {
  constructor(private readonly config: SmtpConfig) {}

  async send(message: MailMessage): Promise<void> {
    void message;
    throw new Error(`SMTP delivery is not implemented yet (host ${this.config.host})`);
  }
}

export function createMailTransport(config: Config, log: Log): MailTransport {
  return config.smtp
    ? new SmtpTransport(config.smtp)
    : new ConsoleTransport({ isProduction: config.isProduction, log });
}

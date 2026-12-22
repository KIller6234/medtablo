// Outgoing mail (ADR 0022). A transport only delivers; the text of a mail is built in templates.ts.
import type { FastifyBaseLogger } from 'fastify';
import nodemailer from 'nodemailer';
import type { Config, SmtpConfig } from '../config.js';

export type MailKind =
  | 'invitation'
  | 'password_reset'
  | 'email_verification'
  | 'access_expiry'
  | 'platform_setup'
  | 'screen_offline'
  | 'support_reply'
  | 'platform_notice';

/** A mail that may be sent again later: only when what it says (its link) stays valid. */
export interface MailRetry {
  /** A newer mail with the same key replaces the waiting one. */
  key: string;
  /** Asked before every new attempt: false drops the mail (a revoked invitation, a used link). */
  stillWanted?: () => Promise<boolean>;
}

export interface MailMessage {
  to: string;
  subject: string;
  /** Plain text. It carries a one-time link: it is never logged in production. */
  text: string;
  kind: MailKind;
  /** Without it a failed mail is never repeated (queue.ts). */
  retry?: MailRetry;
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

const NETWORK_CODES = new Set([
  'ECONNECTION',
  'ECONNREFUSED',
  'ECONNRESET',
  'EDNS',
  'EPROTOCOL',
  'ESOCKET',
  'ESTREAM',
  'ETIMEDOUT',
]);

/**
 * The only error a delivery throws. It carries the codes and nothing else: the text of the server's
 * answer usually repeats the address, and nodemailer errors carry the command and the envelope.
 */
export class MailDeliveryError extends Error {
  /** Worth another attempt: a 4xx answer or a network failure. A 5xx answer is final. */
  readonly transient: boolean;

  constructor(
    readonly code: string,
    readonly responseCode?: number,
    /** The SMTP command that was refused (`RCPT TO`, `MAIL FROM`, `DATA`). */
    readonly command?: string,
  ) {
    super(`mail delivery failed: ${code}${responseCode ? ` ${responseCode}` : ''}`);
    this.name = 'MailDeliveryError';
    this.transient = responseCode ? responseCode < 500 : NETWORK_CODES.has(code);
  }

  static from(err: unknown): MailDeliveryError {
    const e = (err ?? {}) as { code?: unknown; responseCode?: unknown; command?: unknown };
    const code =
      typeof e.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(e.code) ? e.code : 'EUNKNOWN';
    return new MailDeliveryError(
      code,
      typeof e.responseCode === 'number' && e.responseCode >= 400 ? e.responseCode : undefined,
      typeof e.command === 'string' && /^[A-Z][A-Z ]{2,19}$/.test(e.command)
        ? e.command
        : undefined,
    );
  }
}

/** Answers to RCPT TO that mean "no such mailbox". */
const NO_MAILBOX = new Set([550, 551, 553]);

/** Only this is final for one letter: the address itself is refused. */
export const isRecipientRefused = (e: MailDeliveryError): boolean =>
  e.command === 'RCPT TO' &&
  (e.code === 'EINVALID' || (e.responseCode !== undefined && NO_MAILBOX.has(e.responseCode)));

const IMPLICIT_TLS_PORT = 465;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1']);

/** Test seams: a private CA and implicit TLS on a free port. */
export interface SmtpOverrides {
  ca?: string;
  secure?: boolean;
}

/**
 * 465 = TLS from the first byte; any other port must upgrade with STARTTLS. The certificate is
 * always checked. The one exception is a mail catcher on this machine outside production (Mailpit).
 */
export function smtpOptions(config: SmtpConfig, isProduction: boolean, o: SmtpOverrides = {}) {
  const secure = o.secure ?? config.port === IMPLICIT_TLS_PORT;
  const localCatcher = !isProduction && !secure && LOOPBACK.has(config.host);
  return {
    host: config.host,
    port: config.port,
    secure,
    requireTLS: !secure && !localCatcher,
    ignoreTLS: localCatcher,
    tls: {
      rejectUnauthorized: true,
      minVersion: 'TLSv1.2' as const,
      ...(o.ca ? { ca: o.ca } : {}),
    },
    ...(config.user && config.pass ? { auth: { user: config.user, pass: config.pass } } : {}),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    dnsTimeout: 10_000,
    disableFileAccess: true,
    disableUrlAccess: true,
  };
}

const LINE_BREAK = /[\r\n\0\u0085\u2028\u2029]/;
/** Exactly one bare address: no list, no display name. */
const ONE_ADDRESS = /^[^\s@,;:<>"]+@[^\s@,;:<>"]+$/;

export class SmtpTransport implements MailTransport {
  private readonly mailer;

  constructor(
    private readonly config: SmtpConfig,
    opts: { isProduction?: boolean } & SmtpOverrides = {},
  ) {
    const { isProduction = true, ...overrides } = opts;
    this.mailer = nodemailer.createTransport(smtpOptions(config, isProduction, overrides));
  }

  /** Connects and signs in without sending a letter; throws only the delivery code (СА-12, ADR 0048). */
  async verify(): Promise<void> {
    try {
      await this.mailer.verify();
    } catch (err) {
      throw MailDeliveryError.from(err);
    }
  }

  close(): void {
    this.mailer.close();
  }

  async send(message: MailMessage): Promise<void> {
    const { to, subject, text } = message;
    if (!ONE_ADDRESS.test(to)) throw new MailDeliveryError('EINVALID', undefined, 'RCPT TO');
    if (LINE_BREAK.test(subject) || LINE_BREAK.test(this.config.from)) {
      throw new MailDeliveryError('EINVALID');
    }
    try {
      await this.mailer.sendMail({
        from: this.config.from,
        to: { name: '', address: to },
        subject,
        text,
      });
    } catch (err) {
      // No cause on purpose: the original error repeats the addresses.
      throw MailDeliveryError.from(err);
    }
  }
}

export function createMailTransport(config: Config, log: Log): MailTransport {
  return config.smtp
    ? new SmtpTransport(config.smtp, { isProduction: config.isProduction })
    : new ConsoleTransport({ isProduction: config.isProduction, log });
}

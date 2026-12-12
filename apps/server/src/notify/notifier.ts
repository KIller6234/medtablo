// Outgoing monitoring notifications (ADR 0024), shaped like the mail transport (mail/transport.ts):
// an interface, a console implementation for development and tests, an off implementation for a
// production without Telegram, and the real Telegram client.
//
// The bot token is a secret of the server: it lives only in the environment, is part of the request
// URL (that is how the Bot API works) and therefore must never be put into an error, a log line, a
// response or the database. Every failure is rewritten to a fixed message BEFORE it leaves this
// file; the original error (which may quote the URL) is dropped.
import type { Config } from '../config.js';

export interface NotifyLog {
  info(obj: object | string, msg?: string): void;
  warn(obj: object | string, msg?: string): void;
  error(obj: object | string, msg?: string): void;
}

export interface Notifier {
  readonly kind: 'telegram' | 'console' | 'off';
  /** Rejects with a NotifyError whose message is safe to log. */
  send(text: string): Promise<void>;
}

/** An error whose message never contains the URL, the token or the answer of the service. */
export class NotifyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotifyError';
  }
}

export const TELEGRAM_HOST = 'https://api.telegram.org';
export const TELEGRAM_TIMEOUT_MS = 5_000;
/** Telegram refuses longer texts; ours are short, this is a guard. */
const MAX_TEXT = 4000;

export interface TelegramOptions {
  botToken: string;
  chatId: string;
  /** Test seam; defaults to the global fetch. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export class TelegramNotifier implements Notifier {
  readonly kind = 'telegram' as const;
  readonly #token: string;
  readonly #chatId: string;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;

  constructor(o: TelegramOptions) {
    this.#token = o.botToken;
    this.#chatId = o.chatId;
    this.#fetch = o.fetch ?? fetch;
    this.#timeoutMs = o.timeoutMs ?? TELEGRAM_TIMEOUT_MS;
  }

  async send(text: string): Promise<void> {
    let res: Response;
    try {
      res = await this.#fetch(`${TELEGRAM_HOST}/bot${this.#token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          chat_id: this.#chatId,
          text: text.slice(0, MAX_TEXT),
          disable_web_page_preview: true,
        }),
        signal: AbortSignal.timeout(this.#timeoutMs),
        // The host is fixed: a redirect would resend the token elsewhere.
        redirect: 'error',
      });
    } catch (err) {
      const name = (err as { name?: string } | null)?.name;
      throw new NotifyError(
        name === 'AbortError' || name === 'TimeoutError'
          ? 'telegram request timed out'
          : 'telegram request failed',
      );
    }
    // The body is never read: it is not needed and could quote the request.
    void res.body?.cancel().catch(() => undefined);
    if (!res.ok) throw new NotifyError(`telegram answered HTTP ${res.status}`);
  }
}

/** Development and tests: keeps the last messages and logs them (no secret is ever in a text). */
export class ConsoleNotifier implements Notifier {
  readonly kind = 'console' as const;
  readonly outbox: string[] = [];
  constructor(private readonly log: NotifyLog) {}

  async send(text: string): Promise<void> {
    this.outbox.push(text);
    if (this.outbox.length > 100) this.outbox.shift();
    this.log.info({ notification: text }, 'notification (console, not sent)');
  }
}

/** Production without Telegram: nothing is sent. */
export class OffNotifier implements Notifier {
  readonly kind = 'off' as const;
  async send(): Promise<void> {}
}

/** Telegram when both variables are set; the console outside production; off in production. */
export function createNotifier(
  config: Config,
  log: NotifyLog,
  seams: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Notifier {
  if (config.telegram) {
    return new TelegramNotifier({
      botToken: config.telegram.botToken,
      chatId: config.telegram.chatId,
      ...(seams.fetch ? { fetch: seams.fetch } : {}),
      ...(seams.timeoutMs ? { timeoutMs: seams.timeoutMs } : {}),
    });
  }
  return config.isProduction ? new OffNotifier() : new ConsoleNotifier(log);
}

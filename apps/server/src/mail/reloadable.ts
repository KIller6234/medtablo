// СА-12 (ADR 0048): the mail transport the app hands to everyone is this one object; the real
// transport behind it is replaced when the SMTP settings of the platform change. Callers keep
// their reference, so nothing needs a restart. `outbox` and `pendingCount` look through to the real
// transport for the development console and for the tests.
import { ConsoleTransport, type MailMessage, type MailTransport } from './transport.js';
import type { RetryingTransport } from './queue.js';

export class ReloadableMailTransport implements MailTransport {
  constructor(private current: MailTransport) {}

  /** Returns the transport that was in use. */
  swap(next: MailTransport): MailTransport {
    const old = this.current;
    this.current = next;
    return old;
  }

  get inner(): MailTransport {
    return this.current;
  }

  send(message: MailMessage): Promise<void> {
    return this.current.send(message);
  }

  /** The development console's mails (empty when a real transport is behind). */
  get outbox(): MailMessage[] {
    return this.current instanceof ConsoleTransport ? this.current.outbox : [];
  }

  pendingCount(): number {
    return 'pendingCount' in this.current ? (this.current as RetryingTransport).pendingCount() : 0;
  }
}

/** True when nothing is delivered: the development console (SMTP is not configured). */
export const isConsoleTransport = (transport: MailTransport): boolean =>
  (transport instanceof ReloadableMailTransport ? transport.inner : transport) instanceof
  ConsoleTransport;

/**
 * A retry queue that was replaced still holds letters that wait for their turn: it is stopped after
 * `delayMs` (the longest wait of a retry), not at once, and then leaves the list that the app stops
 * at close, so replacing the server again and again does not pile queues up.
 */
export function retireTransport(
  list: RetryingTransport[],
  old: RetryingTransport,
  delayMs: number,
): void {
  const timer = setTimeout(() => {
    void old.stop().finally(() => {
      const at = list.indexOf(old);
      if (at >= 0) list.splice(at, 1);
    });
  }, delayMs);
  timer.unref();
}

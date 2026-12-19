// Repeats of mails that failed for a temporary reason (Д4). The caller of `send` always learns the
// result of the FIRST attempt, so no answer says "sent" about a mail that has not left, and no
// request waits for a repeat. The queue lives in memory: a restart loses what was waiting (the
// person asks again: a new reset link, a new invitation).
import type { FastifyBaseLogger } from 'fastify';
import { BoundedTtlCache } from '../rate-limit.js';
import { settleWithin } from '../settle.js';
import { MailDeliveryError, type MailMessage, type MailTransport } from './transport.js';

/** All within the hour a password reset link lives. */
const DEFAULT_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000] as const;
const MAX_PENDING = 200;
/** A quarter of the queue is kept for password resets: invitations cannot push them out. */
const OTHERS_SHARE = 0.75;
/** Repeats of one key a day: new requests of the same account do not multiply them without end. */
const REPEATS_PER_KEY_DAY = 6;
const DAY_MS = 86_400_000;
const STOP_WAIT_MS = 2_000;

export interface RetryingTransport extends MailTransport {
  pendingCount(): number;
  /** Drops what waits (shutdown) and waits a short time for the running attempts. */
  stop(): Promise<void>;
}

export function createRetryingTransport(
  inner: MailTransport,
  opts: {
    log: Pick<FastifyBaseLogger, 'info' | 'warn' | 'error'>;
    delaysMs?: readonly number[];
    maxPending?: number;
  },
): RetryingTransport {
  const { log, delaysMs = DEFAULT_DELAYS_MS, maxPending = MAX_PENDING } = opts;
  const pending = new Map<string, { timer: NodeJS.Timeout; kind: MailMessage['kind'] }>();
  const repeats = new BoundedTtlCache<{ count: number; until: number }>(10_000);
  /** The newest mail of a key: an older one that fails late must not come back. */
  const latest = new Map<string, MailMessage>();
  const running = new Set<Promise<void>>();
  let stopped = false;

  const forget = (key: string, message: MailMessage) => {
    if (latest.get(key) === message) latest.delete(key);
  };
  const cancel = (key: string) => {
    clearTimeout(pending.get(key)?.timer);
    pending.delete(key);
  };
  const isTemporary = (err: unknown) => !(err instanceof MailDeliveryError) || err.transient;

  const isReset = (kind: MailMessage['kind']) => kind === 'password_reset';
  const full = (message: MailMessage) =>
    pending.size >= maxPending ||
    (!isReset(message.kind) &&
      [...pending.values()].filter((p) => !isReset(p.kind)).length >=
        Math.floor(maxPending * OTHERS_SHARE));

  function schedule(key: string, message: MailMessage, attempt: number): void {
    const used = repeats.get(key)?.value ?? { count: 0, until: Date.now() + DAY_MS };
    const worn = used.count >= REPEATS_PER_KEY_DAY;
    if (stopped || worn || full(message)) {
      forget(key, message);
      if (!stopped) {
        log.warn(
          { kind: message.kind },
          worn ? 'mail repeated too often today: not repeated' : 'mail retry queue is full',
        );
      }
      return;
    }
    used.count += 1;
    repeats.set(key, used, Math.max(1, used.until - Date.now()));
    const timer = setTimeout(() => {
      pending.delete(key);
      const work = repeat(key, message, attempt);
      running.add(work);
      void work.finally(() => running.delete(work));
    }, delaysMs[attempt]);
    timer.unref();
    pending.set(key, { timer, kind: message.kind });
  }

  async function repeat(key: string, message: MailMessage, attempt: number): Promise<void> {
    try {
      const wanted = (await message.retry?.stillWanted?.()) ?? true;
      // A newer mail of the key may have gone out while we asked.
      if (!wanted || latest.get(key) !== message) return forget(key, message);
      await inner.send(message);
      forget(key, message);
      log.info({ kind: message.kind, attempt: attempt + 2 }, 'mail delivered on a repeat');
    } catch (err) {
      if (latest.get(key) !== message) return;
      if (isTemporary(err) && attempt + 1 < delaysMs.length) {
        schedule(key, message, attempt + 1);
        return;
      }
      forget(key, message);
      log.error(
        { err: { message: (err as Error).message }, kind: message.kind },
        'mail not delivered: no more attempts',
      );
    }
  }

  return {
    async send(message) {
      const key = message.retry?.key;
      if (key === undefined) return inner.send(message);
      cancel(key);
      latest.set(key, message);
      try {
        await inner.send(message);
        forget(key, message);
      } catch (err) {
        // Only what is known to be temporary: an unknown transport is not repeated.
        const again = err instanceof MailDeliveryError && err.transient && delaysMs.length > 0;
        if (again && latest.get(key) === message) schedule(key, message, 0);
        else forget(key, message);
        throw err;
      }
    },
    pendingCount: () => pending.size,
    async stop() {
      stopped = true;
      if (pending.size > 0)
        log.warn({ lost: pending.size }, 'mails waiting for a repeat are dropped');
      for (const key of [...pending.keys()]) cancel(key);
      latest.clear();
      await settleWithin(Promise.allSettled([...running]), STOP_WAIT_MS);
    },
  };
}

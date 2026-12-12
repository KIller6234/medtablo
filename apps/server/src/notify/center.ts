// The notification centre: one entry (`raise`) for every monitoring event. It never throws, never
// blocks its caller on a slow service (the transport has its own timeout), and does not repeat an
// event of the same type more often than the dedup window.
import type { Notifier, NotifyLog } from './notifier.js';

export type NotifyType = 'db_down' | 'access_job_stale' | 'screens_offline' | 'alerts_poller';

export type RaiseResult = 'sent' | 'deduped' | 'failed' | 'off';

/** A failed send is retried after this long at most, even with a long dedup window. */
export const RETRY_AFTER_FAILURE_MS = 5 * 60_000;

export interface CenterOptions {
  notifier: Notifier;
  log: NotifyLog;
  clock: () => number;
  /** Minimum time between two messages of one type. */
  dedupMs: number;
}

export function createNotificationCenter(o: CenterOptions) {
  const nextAllowed = new Map<NotifyType, number>();
  const inFlight = new Set<NotifyType>();
  return {
    kind: o.notifier.kind,
    async raise(type: NotifyType, text: string): Promise<RaiseResult> {
      if (o.notifier.kind === 'off') return 'off';
      const now = o.clock();
      if (inFlight.has(type) || now < (nextAllowed.get(type) ?? 0)) return 'deduped';
      inFlight.add(type);
      try {
        await o.notifier.send(text);
        nextAllowed.set(type, o.clock() + o.dedupMs);
        return 'sent';
      } catch (err) {
        nextAllowed.set(type, o.clock() + Math.min(o.dedupMs, RETRY_AFTER_FAILURE_MS));
        // The type and the safe reason only: never the text, never an error object (cause chains).
        o.log.warn(
          {
            type,
            reason:
              err instanceof Error && err.name === 'NotifyError' ? err.message : 'send failed',
          },
          'notification not delivered',
        );
        return 'failed';
      } finally {
        inFlight.delete(type);
      }
    },
  };
}
export type NotificationCenter = ReturnType<typeof createNotificationCenter>;

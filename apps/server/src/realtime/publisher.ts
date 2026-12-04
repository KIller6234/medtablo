/** Where a debounced "organization changed" goes. 5.1b plugs the WebSocket registry in here. */
export type PublishSink = (organizationId: string, version: number) => void;

export const NOOP_SINK: PublishSink = () => undefined;

export interface PublisherOptions {
  sink: PublishSink;
  version: (organizationId: string) => number;
  /** Trailing debounce (ADR 0012: 250 ms). */
  debounceMs?: number;
  /** A continuous burst still publishes at least this often (ADR 0012: 1 s). */
  maxWaitMs?: number;
  onError?: (err: unknown) => void;
  now?: () => number;
}

/**
 * Coalesces publishes per organization: trailing debounce with a max wait, so an import of 200
 * rows produces one message and a continuous burst still notifies once a second.
 */
export function createPublisher(o: PublisherOptions) {
  const debounceMs = o.debounceMs ?? 250;
  const maxWaitMs = o.maxWaitMs ?? 1000;
  const now = o.now ?? Date.now;
  let closed = false;
  const pending = new Map<string, { first: number; timer: NodeJS.Timeout }>();

  const fire = (organizationId: string) => {
    const p = pending.get(organizationId);
    if (p) clearTimeout(p.timer);
    pending.delete(organizationId);
    try {
      o.sink(organizationId, o.version(organizationId));
    } catch (err) {
      o.onError?.(err); // a sink must never break the request that triggered it
    }
  };

  return {
    schedule(organizationId: string): void {
      if (closed) return; // after shutdown no timer may be created
      const t = now();
      const p = pending.get(organizationId);
      const first = p?.first ?? t;
      if (p) clearTimeout(p.timer);
      const wait = Math.max(0, Math.min(debounceMs, first + maxWaitMs - t));
      const timer = setTimeout(() => fire(organizationId), wait);
      timer.unref();
      pending.set(organizationId, { first, timer });
    },
    /** Publishes everything pending now (shutdown and tests). */
    flush(): void {
      for (const id of [...pending.keys()]) fire(id);
    },
    /** Drops everything pending without publishing (the sockets are closed anyway). */
    close(): void {
      closed = true;
      for (const p of pending.values()) clearTimeout(p.timer);
      pending.clear();
    },
    pendingCount: () => pending.size,
  };
}
export type Publisher = ReturnType<typeof createPublisher>;

export interface Verdict {
  ok: boolean;
  retryAfterSec: number;
}

interface Bucket {
  start: number;
  count: number;
}

/**
 * Fixed-window counter per key with an injected clock (tests move time without sleeping). In
 * process memory like the login lockout; the key space is capped, oldest keys are evicted first.
 */
export class WindowLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly clock: () => number,
    private readonly cap = 10_000,
  ) {}

  private live(key: string): Bucket | undefined {
    const b = this.buckets.get(key);
    if (b && this.clock() - b.start >= this.windowMs) {
      this.buckets.delete(key);
      return undefined;
    }
    return b;
  }

  private verdict(b: Bucket | undefined): Verdict {
    if (!b || b.count < this.max) return { ok: true, retryAfterSec: 0 };
    const left = b.start + this.windowMs - this.clock();
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil(left / 1000)) };
  }

  /** Is the key under its limit? Records nothing. */
  peek(key: string): Verdict {
    return this.verdict(this.live(key));
  }

  /** Counts the event when the key is under its limit; otherwise refuses without counting. */
  hit(key: string): Verdict {
    const v = this.peek(key);
    if (v.ok) this.record(key);
    return v;
  }

  /** Counts the event unconditionally (failed attempts are recorded after the fact). */
  record(key: string): void {
    const b = this.live(key);
    if (b) {
      b.count += 1;
      return;
    }
    while (this.buckets.size >= this.cap) {
      const oldest = this.buckets.keys().next().value;
      if (oldest === undefined) break;
      this.buckets.delete(oldest);
    }
    this.buckets.set(key, { start: this.clock(), count: 1 });
  }
}

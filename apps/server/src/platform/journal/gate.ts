// Limits of the CSV export per platform user (not per IP: behind Cloudflare many staff may share
// one address, and one account may come from many): a few at a time and a few a minute.
import type { Readable } from 'node:stream';

export interface ExportGateOptions {
  /** Exports of one user that may be running at once. */
  maxConcurrent: number;
  /** Exports of one user that may be started within a minute. */
  perMinute: number;
}

export type Admission = { ok: true; release: () => void } | { ok: false; retryAfterSec: number };

const MINUTE = 60_000;

export function createExportGate({ maxConcurrent, perMinute }: ExportGateOptions) {
  const active = new Map<string, number>();
  const starts = new Map<string, number[]>();

  return {
    acquire(userId: string, now: number): Admission {
      const recent = (starts.get(userId) ?? []).filter((at) => now - at < MINUTE);
      const running = active.get(userId) ?? 0;
      if (recent.length >= perMinute) {
        const oldest = recent[0]!;
        return { ok: false, retryAfterSec: Math.max(1, Math.ceil((oldest + MINUTE - now) / 1000)) };
      }
      if (running >= maxConcurrent) return { ok: false, retryAfterSec: 5 };
      starts.set(userId, [...recent, now]);
      active.set(userId, running + 1);
      let released = false;
      return {
        ok: true,
        release() {
          if (released) return;
          released = true;
          const left = (active.get(userId) ?? 1) - 1;
          if (left <= 0) active.delete(userId);
          else active.set(userId, left);
        },
      };
    },
  };
}

/** The slot is freed when the stream ends, fails or the client goes away (`close` covers all). */
export function releaseOnClose(stream: Readable, release: () => void): Readable {
  stream.once('close', release);
  return stream;
}

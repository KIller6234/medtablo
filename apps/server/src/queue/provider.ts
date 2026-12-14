// QueueProvider: the seam between the poller and a clinic's queue system (R1.13, ADR 0014).
// The poller (service.ts) knows only this interface: `fetchCalls()` -> calls `{ticket, cabinet}` or a
// classified error. SuoqProvider is the current implementation: a Bearer GET of one URL whose JSON
// is read by configurable field paths. When the customer's SuoQ / QMS Global API collection arrives
// (docs/integrations/suoq/), only the provider changes (or a sibling is added): transport safety
// (SSRF, size, time, no redirects) stays in the fetcher, the schedule/backoff/cache in the poller.
import { extractCalls, type QueueCall, type QueueSettings } from '@medtablo/shared';
import type { QueueFetcher, QueueFetchError } from './fetcher.js';
import type { SsrfPolicy } from './ssrf.js';

export type QueueProviderResult =
  | {
      kind: 'ok';
      calls: QueueCall[];
      rawCount: number;
      skipped: number;
      fieldsSeen: string[];
      httpStatus: number;
    }
  | { kind: 'error'; error: QueueFetchError };

export interface QueueProvider {
  readonly id: string;
  /** Never throws. The result holds kinds and numbers only: no key, no server text. */
  fetchCalls(): Promise<QueueProviderResult>;
}

export interface SuoqSource extends Pick<
  QueueSettings,
  'listField' | 'ticketField' | 'cabinetField'
> {
  url: string;
  /** Decrypted API key (Preferences -> API Key); null = no header. Lives only for one request. */
  key: string | null;
  policy: SsrfPolicy;
  timeoutMs?: number;
}

/** Builds the provider of one organization from its saved settings and the decrypted key. */
export type QueueProviderFactory = (source: SuoqSource) => QueueProvider;

export function createSuoqProvider(source: SuoqSource, fetcher: QueueFetcher): QueueProvider {
  return {
    id: 'suoq',
    async fetchCalls() {
      let res: Awaited<ReturnType<QueueFetcher>>;
      try {
        res = await fetcher({
          url: source.url,
          key: source.key,
          policy: source.policy,
          ...(source.timeoutMs ? { timeoutMs: source.timeoutMs } : {}),
        });
      } catch {
        // The message is dropped on purpose: it could echo the request (and the key).
        return { kind: 'error', error: { kind: 'network' } };
      }
      if (res.kind === 'error') return res;
      const ex = extractCalls(res.json, source);
      if (!ex.ok)
        return { kind: 'error', error: { kind: 'bad_shape', httpStatus: res.httpStatus } };
      return {
        kind: 'ok',
        calls: ex.calls,
        rawCount: ex.rawCount,
        skipped: ex.skipped,
        fieldsSeen: ex.fieldsSeen,
        httpStatus: res.httpStatus,
      };
    },
  };
}

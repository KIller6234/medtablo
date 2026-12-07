// The only code that talks to api.ukrainealarm.com (ADR 0015, docs/ALERTS.md). Security properties,
// all tested:
// - the URL is fixed configuration (base from env + the constant path `/api/v3/alerts`): nothing
//   from a request, a setting or an upstream answer ever becomes part of it;
// - the key goes in the `Authorization` header AS IS (no "Bearer"), never in a URL, and no value
//   derived from the key or from an upstream answer (body text, headers) is put into a returned
//   error or a log line;
// - redirects are not followed (the key must not leave for another host);
// - ONE hard deadline covers connect, headers AND the body read (race + abort);
// - the body is read in a stream and cut at a cap on DECODED bytes (a compressed bomb included);
// - a bad answer is an error, never a guess: the caller keeps its previous snapshot;
// - it never throws: every failure is a typed result.
import { BadSnapshotError, normalizeAlerts, type AlertSnapshot } from './normalize.js';

/** Whole request including the body read. */
export const REQUEST_DEADLINE_MS = 15_000;
/** Decoded body cap for /alerts (the real answer is ~20 KB). */
export const ALERTS_MAX_BODY_BYTES = 2 * 1024 * 1024;
export const MAX_RETRY_AFTER_SEC = 300;
/** The only path the service ever requests. */
export const ALERTS_PATH = '/api/v3/alerts';

export type UpstreamErrorKind =
  | 'auth' // 401 / 403: key wrong, revoked, blocked
  | 'rate_limit' // 429
  | 'upstream' // any other non-2xx (5xx, Cloudflare 52x, a redirect answer)
  | 'timeout'
  | 'network' // DNS, connection, TLS, a redirect refused by fetch
  | 'bad_response'; // not JSON, wrong shape, too big

export interface UpstreamError {
  kind: UpstreamErrorKind;
  httpStatus?: number;
  /** From a 429's `Retry-After`, seconds, capped at 5 min. */
  retryAfterSec?: number;
}

export type UpstreamResult =
  { kind: 'ok'; snapshot: AlertSnapshot } | { kind: 'error'; error: UpstreamError };

export interface AlertsClientOptions {
  /** An origin, e.g. `https://api.ukrainealarm.com`. */
  baseUrl: string;
  /** The key, sent as the `Authorization` header value exactly as given. */
  token: string;
  deadlineMs?: number;
  maxBytes?: number;
  /** Test seam. */
  fetchImpl?: typeof fetch;
}

const fail = (error: UpstreamError): UpstreamResult => ({ kind: 'error', error });

/** Reads at most `max` decoded bytes; null when the body is bigger. */
async function readCapped(res: Response, max: number): Promise<string | null> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Seconds from a numeric `Retry-After`; an HTTP-date or anything else is "not given". */
export function parseRetryAfter(h: string | null): number | undefined {
  if (!h || !/^\d{1,6}$/.test(h.trim())) return undefined;
  return Math.min(Number(h.trim()), MAX_RETRY_AFTER_SEC);
}

export function createAlertsClient(o: AlertsClientOptions) {
  const deadlineMs = o.deadlineMs ?? REQUEST_DEADLINE_MS;
  const maxBytes = o.maxBytes ?? ALERTS_MAX_BODY_BYTES;
  const doFetch = o.fetchImpl ?? fetch;
  const base = o.baseUrl.replace(/\/+$/, '');

  /** `GET /api/v3/alerts`: one request, no retries (the service decides when to ask again). */
  async function alerts(): Promise<UpstreamResult> {
    // ONE hard deadline for the whole exchange (connect, headers AND body). `AbortSignal.timeout`
    // alone does not end a body that stalls after the headers were sent (a half-dead proxy): the
    // request never settles and the poller freezes. The deadline aborts the request AND rejects
    // the race, so this function returns no matter what the transport does.
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(Object.assign(new Error('deadline'), { name: 'TimeoutError' }));
      }, deadlineMs);
    });
    const exchange = exchangeWith(controller.signal);
    exchange.catch(() => undefined); // a late failure of the abandoned exchange is not an error
    try {
      return await Promise.race([exchange, deadline]);
    } catch (err) {
      // Only the error NAME is looked at: a message may quote the header value.
      const name = (err as { name?: string } | null)?.name;
      return fail({
        kind: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network',
      });
    } finally {
      clearTimeout(timer);
    }

    async function exchangeWith(signal: AbortSignal): Promise<UpstreamResult> {
      const res = await doFetch(`${base}${ALERTS_PATH}`, {
        method: 'GET',
        headers: {
          authorization: o.token,
          accept: 'application/json',
          'accept-encoding': 'identity',
          'user-agent': 'alerts-poller/2',
        },
        // A redirect makes fetch throw (network): the key must not leave for another host.
        redirect: 'error',
        signal,
      });
      if (res.status !== 200) {
        const ra = parseRetryAfter(res.headers.get('retry-after'));
        await res.body?.cancel().catch(() => undefined); // an error body is never read or used
        const status = res.status;
        const kind: UpstreamErrorKind =
          status === 401 || status === 403 ? 'auth' : status === 429 ? 'rate_limit' : 'upstream';
        return fail({
          kind,
          httpStatus: status,
          ...(status === 429 && ra !== undefined ? { retryAfterSec: ra } : {}),
        });
      }
      const text = await readCapped(res, maxBytes);
      if (text === null) return fail({ kind: 'bad_response' });
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        return fail({ kind: 'bad_response' });
      }
      try {
        return { kind: 'ok', snapshot: normalizeAlerts(json) };
      } catch (e) {
        if (e instanceof BadSnapshotError) return fail({ kind: 'bad_response' });
        throw e;
      }
    }
  }

  return { alerts };
}
export type AlertsClient = ReturnType<typeof createAlertsClient>;

// The only code that talks to api.alerts.in.ua (docs/ALERTS.md). Security properties, all tested:
// - the base URL is fixed configuration (env), never taken from a request or from settings; the
//   only variable part of a URL is a uid that must be 1-8 digits;
// - the token goes in the `Authorization` header only (never the query), and no value derived from
//   an upstream answer (body text, headers) is ever put into a returned error or a log line;
// - redirects are not followed (the header must not leave for another host);
// - 10 s timeout, 1 MiB body limit, strict shape check: a bad answer is an error, not a guess;
// - it never throws: every failure is a typed result.
import {
  ALERT_UID_PATTERN,
  parseOblastStatuses,
  parseRegionStatus,
  type AlertStatusChar,
} from '@medtablo/shared';

export const UPSTREAM_TIMEOUT_MS = 10_000;
export const MAX_BODY_BYTES = 1024 * 1024;
const MAX_RETRY_AFTER_SEC = 300;

export type UpstreamErrorKind =
  | 'unauthorized' // 401: token missing, wrong, revoked
  | 'forbidden' // 403: IP blocked or API unavailable in the country
  | 'rate_limited' // 429
  | 'http_error' // any other non-2xx
  | 'timeout'
  | 'network'
  | 'bad_response' // not JSON, wrong shape, too big
  | 'bad_request'; // a uid that is not digits (a bug upstream of us)

export interface UpstreamError {
  kind: UpstreamErrorKind;
  httpStatus?: number;
  /** From a 429's `Retry-After`, seconds, capped. */
  retryAfterSec?: number;
}

export type UpstreamResult<T> =
  | { kind: 'ok'; value: T; lastModified: string | null }
  | { kind: 'not_modified' }
  | { kind: 'error'; error: UpstreamError };

export interface AlertsClientOptions {
  baseUrl: string;
  token: string;
  timeoutMs?: number;
  maxBytes?: number;
  /** Test seam. */
  fetchImpl?: typeof fetch;
}

const fail = (error: UpstreamError): UpstreamResult<never> => ({ kind: 'error', error });

/** Reads at most `max` bytes; null when the body is bigger. */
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

function retryAfter(h: string | null): number | undefined {
  if (!h || !/^\d{1,6}$/.test(h.trim())) return undefined;
  return Math.min(Number(h.trim()), MAX_RETRY_AFTER_SEC);
}

const IMS_OK = /^[\x20-\x7e]{1,64}$/;

export function createAlertsClient(o: AlertsClientOptions) {
  const timeoutMs = o.timeoutMs ?? UPSTREAM_TIMEOUT_MS;
  const maxBytes = o.maxBytes ?? MAX_BODY_BYTES;
  const doFetch = o.fetchImpl ?? fetch;
  const base = o.baseUrl.replace(/\/+$/, '');

  async function get<T>(
    path: string,
    parse: (v: unknown) => T | null,
    ifModifiedSince?: string | null,
  ): Promise<UpstreamResult<T>> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${o.token}`,
      accept: 'application/json',
      'user-agent': 'alerts-poller/1',
    };
    if (ifModifiedSince && IMS_OK.test(ifModifiedSince)) {
      headers['if-modified-since'] = ifModifiedSince;
    }
    // ONE hard deadline for the whole exchange (connect, headers AND body). `AbortSignal.timeout`
    // alone did not end a body that stalls after the headers were sent (a half-dead proxy): the
    // request never settled and the poller froze. The deadline aborts the request and also
    // rejects the race, so this function returns no matter what the transport does.
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(Object.assign(new Error('deadline'), { name: 'TimeoutError' }));
      }, timeoutMs);
    });
    const exchange = exchangeWith(controller.signal);
    exchange.catch(() => undefined); // a late failure of the abandoned exchange is not an error
    try {
      return await Promise.race([exchange, deadline]);
    } catch (err) {
      const name = (err as { name?: string } | null)?.name;
      return fail({
        kind: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network',
      });
    } finally {
      clearTimeout(timer);
    }

    async function exchangeWith(signal: AbortSignal): Promise<UpstreamResult<T>> {
      const res = await doFetch(`${base}${path}`, {
        method: 'GET',
        headers,
        // Never followed (the token must not leave for another host); a 3xx is an error below.
        // `redirect: 'error'` also made a stalled body outlive the timeout.
        redirect: 'manual',
        signal,
      });
      if (res.status === 304) {
        await res.body?.cancel().catch(() => undefined);
        return { kind: 'not_modified' };
      }
      if (!res.ok) {
        const ra = retryAfter(res.headers.get('retry-after'));
        await res.body?.cancel().catch(() => undefined); // the text of an error answer is never used
        const status = res.status;
        const kind: UpstreamErrorKind =
          status === 401
            ? 'unauthorized'
            : status === 403
              ? 'forbidden'
              : status === 429
                ? 'rate_limited'
                : 'http_error';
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
      const value = parse(json);
      if (value === null) return fail({ kind: 'bad_response' });
      const lm = res.headers.get('last-modified');
      return { kind: 'ok', value, lastModified: lm && IMS_OK.test(lm) ? lm : null };
    }
  }

  return {
    /** All 27 oblasts in one request. */
    oblasts: (ifModifiedSince?: string | null) =>
      get<string>(
        '/v2/iot/active_air_raid_alerts_by_oblast.json',
        parseOblastStatuses,
        ifModifiedSince,
      ),
    /** One oblast, raion or hromada by uid. */
    region(uid: string, ifModifiedSince?: string | null): Promise<UpstreamResult<AlertStatusChar>> {
      if (!ALERT_UID_PATTERN.test(uid)) return Promise.resolve(fail({ kind: 'bad_request' }));
      return get<AlertStatusChar>(
        `/v2/iot/active_air_raid_alerts/${uid}.json`,
        parseRegionStatus,
        ifModifiedSince,
      );
    },
  };
}
export type AlertsClient = ReturnType<typeof createAlertsClient>;

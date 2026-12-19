// ADR 0029 rule 5: ONE request to the page an admin wants to show on the board, reading only the answer
// headers (`X-Frame-Options`, `Content-Security-Policy: frame-ancestors`). A browser cannot tell a
// framing refusal from a normal load (the `load` event fires either way), so the server looks.
//
// This is an SSRF surface (the address is typed by a clinic admin), so the module has its own limits:
// https only, the socket connects to the address that was validated inside its own `lookup` (no gap
// for DNS rebinding), loopback / private / link-local / CGNAT / multicast / metadata ranges are refused
// on EVERY hop of a redirect (the checks of the queue integration are reused), at most 3 redirects, each
// hop must pass the same address rules and the allowlist, no cookies, no credentials, a fixed generic
// User-Agent, short timeouts, and the body is never read: the request is destroyed after the headers.
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { LookupFunction } from 'node:net';
import { parseEmbedUrl, PSL_RULES, type EmbedProbeState } from '@medtablo/shared';
import {
  BlockedAddressError,
  checkTarget,
  guardedLookup,
  STRICT_POLICY,
  type Resolver,
  type SsrfPolicy,
} from '../queue/ssrf.js';

export const PROBE_HOP_TIMEOUT_MS = 5_000;
export const PROBE_TOTAL_TIMEOUT_MS = 12_000;
export const PROBE_MAX_REDIRECTS = 3;
export const PROBE_PER_MINUTE = 6;
/** Process-wide safety cap only; the working limit is one running probe per organization. */
export const PROBE_PARALLEL = 50;
const USER_AGENT = 'MedTablo-Embed-Check/1 (+header check, no content is read)';

export type HeaderBag = Record<string, string | string[] | undefined>;
export type HeadersResult =
  | { kind: 'response'; status: number; headers: HeaderBag }
  | { kind: 'error'; reason: 'blocked_address' | 'timeout' | 'network' };
/** Fetches the status and headers of one URL (no redirects followed). Replaceable in tests. */
export type HeadersTransport = (url: URL, o: { timeoutMs: number }) => Promise<HeadersResult>;

export interface ProbeResult {
  state: EmbedProbeState;
  /** Short technical reason; shown in the cabinet only. */
  reason?: string;
}

const first = (v: string | string[] | undefined): string =>
  Array.isArray(v) ? v.join(',') : (v ?? '');

/** Does one `frame-ancestors` source let the board (the host that frames the page) in? */
function ancestorAllows(source: string, boardHost: string): boolean {
  const s = source.trim().toLowerCase();
  if (s === '' || s === "'none'" || s === "'self'") return false;
  if (s === '*' || s === 'https:' || s === 'http:') return true;
  if (s.endsWith(':') || s.startsWith("'")) return false; // another scheme, a nonce or a hash
  const host = s
    .replace(/^https?:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/:(?:\d+|\*)$/, '');
  if (host.startsWith('*.'))
    return boardHost.endsWith(host.slice(1)) && boardHost.length > host.length - 1;
  return host === boardHost;
}

/**
 * Whether the answer headers forbid a frame of `boardHost`. `X-Frame-Options` DENY, SAMEORIGIN and
 * ALLOW-FROM all count as a refusal (the board is another origin). Every policy of a CSP list is
 * enforced by a browser, so every one that has `frame-ancestors` must let the board in.
 */
export function evaluateFrameHeaders(
  headers: HeaderBag,
  boardHost: string,
): { blocked: false } | { blocked: true; reason: 'x-frame-options' | 'frame-ancestors' } {
  const xfo = first(headers['x-frame-options']).toLowerCase();
  if (/(^|[\s,])(deny|sameorigin|allow-from)/.test(xfo))
    return { blocked: true, reason: 'x-frame-options' };
  const host = boardHost.toLowerCase();
  for (const policy of first(headers['content-security-policy']).split(',')) {
    for (const directive of policy.split(';')) {
      const [name, ...sources] = directive.trim().split(/\s+/);
      if (name?.toLowerCase() !== 'frame-ancestors') continue;
      if (!sources.some((src) => ancestorAllows(src, host)))
        return { blocked: true, reason: 'frame-ancestors' };
    }
  }
  return { blocked: false };
}

export interface TransportOptions {
  policy?: SsrfPolicy;
  /** Test seam: DNS. */
  resolver?: Resolver;
}

/**
 * The real transport: a GET whose headers are read and whose socket is destroyed right after. The
 * address that is connected to is the one `guardedLookup` validated (see queue/ssrf.ts).
 */
export function createHeadersTransport(o: TransportOptions = {}): HeadersTransport {
  const policy = o.policy ?? STRICT_POLICY;
  return (url, { timeoutMs }) =>
    new Promise<HeadersResult>((resolve) => {
      if (!checkTarget(url.href, policy).ok) {
        resolve({ kind: 'error', reason: 'blocked_address' });
        return;
      }
      let settled = false;
      const hold: { timer?: NodeJS.Timeout } = {};
      const done = (r: HeadersResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(hold.timer);
        resolve(r);
      };
      const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
      const guarded = guardedLookup(policy, o.resolver);
      const lookup: LookupFunction = (hostname, options, callback) =>
        guarded(hostname, options, (err, address, family) => callback(err, address ?? '', family));
      let req: ReturnType<typeof send>;
      try {
        req = send(url, {
          method: 'GET',
          agent: false, // one request, one socket, then gone
          lookup,
          // A self-signed certificate is accepted only in the local mode (loopback allowed: dev, e2e).
          ...(url.protocol === 'https:' && policy.allowLoopback
            ? { rejectUnauthorized: false }
            : {}),
          headers: {
            accept: 'text/html',
            'accept-encoding': 'identity',
            'user-agent': USER_AGENT,
          },
        });
      } catch {
        done({ kind: 'error', reason: 'network' });
        return;
      }
      hold.timer = setTimeout(() => {
        done({ kind: 'error', reason: 'timeout' });
        req.destroy();
      }, timeoutMs);
      hold.timer.unref();
      req.on('error', (err: NodeJS.ErrnoException) =>
        done({
          kind: 'error',
          reason:
            err instanceof BlockedAddressError || err.code === 'ESSRF'
              ? 'blocked_address'
              : 'network',
        }),
      );
      req.on('response', (res) => {
        const headers: IncomingHttpHeaders = res.headers;
        done({ kind: 'response', status: res.statusCode ?? 0, headers });
        // The body is never read.
        res.destroy();
        req.destroy();
      });
      req.end();
    });
}

export interface ProbeInput {
  url: string;
  allow: readonly string[];
  own: readonly string[];
  /** Host of the board page (the framing site) for `frame-ancestors`. */
  boardHost: string;
}
export interface ProbeOptions {
  transport: HeadersTransport;
  hopTimeoutMs?: number;
  totalTimeoutMs?: number;
  maxRedirects?: number;
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * Checks the page: follows at most `maxRedirects` redirects, every hop must pass `parseEmbedUrl`
 * (https, public name, not ours, on the allowlist) BEFORE it is requested.
 */
export async function probeEmbed(input: ProbeInput, o: ProbeOptions): Promise<ProbeResult> {
  const maxRedirects = o.maxRedirects ?? PROBE_MAX_REDIRECTS;
  const deadline = Date.now() + (o.totalTimeoutMs ?? PROBE_TOTAL_TIMEOUT_MS);
  let current = input.url;
  for (let hop = 0; ; hop++) {
    const checked = parseEmbedUrl(current, {
      allow: input.allow,
      own: input.own,
      rules: PSL_RULES,
    });
    if (!checked.ok) {
      return hop === 0
        ? { state: 'unreachable', reason: `invalid_${checked.code}` }
        : { state: 'redirect_off_list', reason: checked.code };
    }
    const left = deadline - Date.now();
    if (left <= 0) return { state: 'unreachable', reason: 'timeout' };
    const res = await o.transport(new URL(checked.url), {
      timeoutMs: Math.min(o.hopTimeoutMs ?? PROBE_HOP_TIMEOUT_MS, left),
    });
    if (res.kind === 'error') return { state: 'unreachable', reason: res.reason };
    if (REDIRECTS.has(res.status)) {
      if (hop >= maxRedirects) return { state: 'unreachable', reason: 'too_many_redirects' };
      const location = first(res.headers.location).split(',')[0]?.trim() ?? '';
      if (location === '') return { state: 'unreachable', reason: `http_${res.status}` };
      try {
        current = new URL(location, checked.url).href;
      } catch {
        return { state: 'unreachable', reason: 'bad_location' };
      }
      continue;
    }
    // A refusal of OUR request (a login page, a bot filter, a rate limit) says nothing about a browser
    // on the board: it is reported as "could not tell" and the page is still shown.
    if (res.status === 401 || res.status === 403 || res.status === 429)
      return { state: 'inconclusive', reason: `http_${res.status}` };
    if (res.status < 200 || res.status > 299)
      return { state: 'unreachable', reason: `http_${res.status}` };
    const verdict = evaluateFrameHeaders(res.headers, input.boardHost);
    return verdict.blocked ? { state: 'blocked', reason: verdict.reason } : { state: 'ok' };
  }
}

export interface ProbeGate {
  acquire(
    organizationId: string,
  ): { ok: true; release(): void } | { ok: false; reason: 'rate' | 'busy' };
}

/**
 * At most `perMinute` probes a minute and ONE running probe per organization; `parallel` is only a safety
 * cap for the whole process (large on purpose: a clinic must not be refused because another one is busy).
 */
export function createProbeGate(
  o: { perMinute?: number; parallel?: number; now?: () => number } = {},
): ProbeGate {
  const perMinute = o.perMinute ?? PROBE_PER_MINUTE;
  const parallel = o.parallel ?? PROBE_PARALLEL;
  const now = o.now ?? Date.now;
  const starts = new Map<string, number[]>();
  const runningBy = new Set<string>();
  let running = 0;
  return {
    acquire(organizationId) {
      // One check at a time per organization (a double click), never another clinic's turn.
      if (runningBy.has(organizationId) || running >= parallel)
        return { ok: false, reason: 'busy' };
      const t = now();
      const recent = (starts.get(organizationId) ?? []).filter((s) => t - s < 60_000);
      if (recent.length >= perMinute) {
        starts.set(organizationId, recent);
        return { ok: false, reason: 'rate' };
      }
      recent.push(t);
      starts.set(organizationId, recent);
      if (starts.size > 5_000)
        for (const [k, v] of starts) if (v.every((s) => t - s >= 60_000)) starts.delete(k);
      running++;
      runningBy.add(organizationId);
      let released = false;
      return {
        ok: true,
        release() {
          if (released) return;
          released = true;
          running--;
          runningBy.delete(organizationId);
        },
      };
    },
  };
}

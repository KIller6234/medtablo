// The only code that talks to the customer's queue system (ADR 0014). Every property is tested
// against hostile servers in fetcher.test.ts: addresses are validated inside the connection's
// `lookup`, redirects are never followed (the key must not leave for another host), the answer is
// never decompressed (no zip bomb), size and time are capped, only JSON is accepted, and nothing
// the server says (body text, headers) ends up in a result: only a kind and a status number.
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { QueueErrorKind } from '@medtablo/shared';
import {
  BlockedAddressError,
  checkTarget,
  guardedLookup,
  type Resolver,
  type SsrfPolicy,
} from './ssrf.js';

export const QUEUE_TIMEOUT_MS = 5_000;
export const QUEUE_MAX_BYTES = 256 * 1024;
/** Deeper JSON is hostile (a list of calls is 3-5 levels): refused before JSON.parse can burn CPU. */
export const QUEUE_MAX_DEPTH = 32;

/** Cheap scan: true when the nesting of `[`/`{` outside strings never exceeds `max`. */
export function jsonDepthOk(text: string, max = QUEUE_MAX_DEPTH): boolean {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (inString) {
      if (c === 0x5c) i++;
      else if (c === 0x22) inString = false;
    } else if (c === 0x22) inString = true;
    else if (c === 0x5b || c === 0x7b) {
      if (++depth > max) return false;
    } else if ((c === 0x5d || c === 0x7d) && depth > 0) depth--;
  }
  return true;
}
const MAX_RETRY_AFTER_SEC = 300;

export interface QueueFetchError {
  kind: QueueErrorKind;
  httpStatus?: number;
  retryAfterSec?: number;
}
export type QueueFetchResult =
  { kind: 'ok'; json: unknown; httpStatus: number } | { kind: 'error'; error: QueueFetchError };

export interface QueueFetchRequest {
  url: string;
  /** Sent as `Authorization: Bearer`; null = no header. */
  key: string | null;
  policy: SsrfPolicy;
  timeoutMs?: number;
  maxBytes?: number;
  /** Test seam: DNS. */
  resolver?: Resolver;
}
export type QueueFetcher = (req: QueueFetchRequest) => Promise<QueueFetchResult>;

const fail = (error: QueueFetchError): QueueFetchResult => ({ kind: 'error', error });
const JSON_TYPE = /^application\/(?:[\w.+-]+\+)?json\s*(?:;|$)/i;

function retryAfter(h: string | string[] | undefined): number | undefined {
  const v = Array.isArray(h) ? h[0] : h;
  if (!v || !/^\d{1,6}$/.test(v.trim())) return undefined;
  return Math.min(Number(v.trim()), MAX_RETRY_AFTER_SEC);
}

function statusError(res: IncomingMessage): QueueFetchError | null {
  const s = res.statusCode ?? 0;
  if (s >= 200 && s < 300) return null;
  if (s === 401) return { kind: 'unauthorized', httpStatus: s };
  if (s === 403) return { kind: 'forbidden', httpStatus: s };
  if (s === 429) {
    const ra = retryAfter(res.headers['retry-after']);
    return {
      kind: 'rate_limited',
      httpStatus: s,
      ...(ra !== undefined ? { retryAfterSec: ra } : {}),
    };
  }
  if (s >= 300 && s < 400) return { kind: 'redirect', httpStatus: s };
  return { kind: 'http_error', httpStatus: s };
}

export const fetchQueue: QueueFetcher = (req) =>
  new Promise<QueueFetchResult>((resolve) => {
    const target = checkTarget(req.url, req.policy);
    if (!target.ok) {
      resolve(fail({ kind: 'blocked_url' }));
      return;
    }
    const maxBytes = req.maxBytes ?? QUEUE_MAX_BYTES;
    const timeoutMs = req.timeoutMs ?? QUEUE_TIMEOUT_MS;
    const { url } = target;
    let settled = false;
    // Assigned after `done` is defined (done clears it): a function-scoped holder.
    const hold: { timer?: NodeJS.Timeout } = {};
    const done = (r: QueueFetchResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(hold.timer);
      resolve(r);
    };
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    let clientReq: ReturnType<typeof send>;
    try {
      clientReq = send(url, {
        method: 'GET',
        agent: false, // no connection pooling: one request, one socket, then gone
        lookup: guardedLookup(req.policy, req.resolver) as never,
        headers: {
          accept: 'application/json',
          'accept-encoding': 'identity',
          'user-agent': 'MedTablo-Queue/1',
          ...(req.key ? { authorization: `Bearer ${req.key}` } : {}),
        },
      });
    } catch {
      // E.g. a key with characters that cannot be a header value.
      done(fail({ kind: 'network' }));
      return;
    }
    // Settle FIRST, then tear the socket down: destroying emits 'aborted'/'error' synchronously and
    // those would otherwise win with a vaguer kind.
    const abort = (error: QueueFetchError, res?: IncomingMessage) => {
      done(fail(error));
      res?.destroy();
      clientReq.destroy();
    };
    // ONE deadline for the whole exchange (connect, headers, a slow trickle of the body).
    hold.timer = setTimeout(() => abort({ kind: 'timeout' }), timeoutMs);
    hold.timer.unref();

    clientReq.on('error', (err: NodeJS.ErrnoException) => {
      if (err instanceof BlockedAddressError || err.code === 'ESSRF')
        done(fail({ kind: 'blocked_url' }));
      else done(fail({ kind: 'network' }));
    });
    clientReq.on('response', (res) => {
      const bad = statusError(res);
      if (bad) {
        // The body is not read: it could be anything and is never shown.
        abort(bad, res);
        return;
      }
      const encoding = String(res.headers['content-encoding'] ?? 'identity').toLowerCase();
      if (encoding !== 'identity' || !JSON_TYPE.test(String(res.headers['content-type'] ?? ''))) {
        abort({ kind: 'not_json', httpStatus: res.statusCode ?? 200 }, res);
        return;
      }
      const declared = Number(res.headers['content-length']);
      if (Number.isFinite(declared) && declared > maxBytes) {
        abort({ kind: 'too_large', httpStatus: res.statusCode ?? 200 }, res);
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) {
          abort({ kind: 'too_large', httpStatus: res.statusCode ?? 200 }, res);
          return;
        }
        chunks.push(chunk);
      });
      res.on('error', () => done(fail({ kind: 'network' })));
      res.on('aborted', () => done(fail({ kind: 'network' })));
      res.on('end', () => {
        const httpStatus = res.statusCode ?? 200;
        try {
          const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
          if (!jsonDepthOk(text)) throw new Error('too deep');
          done({ kind: 'ok', json: JSON.parse(text) as unknown, httpStatus });
        } catch {
          done(fail({ kind: 'not_json', httpStatus }));
        }
      });
    });
    clientReq.end();
  });

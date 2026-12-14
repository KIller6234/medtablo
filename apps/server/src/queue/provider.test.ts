// Contract tests of the QueueProvider adapter (R1.13) on mock answers. Only local servers: the real
// SuoQ API is never called. When the customer's collection arrives, a new provider must pass the
// same scenarios.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fetchQueue } from './fetcher.js';
import {
  createSuoqProvider,
  type QueueProvider,
  type QueueProviderResult,
  type SuoqSource,
} from './provider.js';
import { DEV_POLICY, STRICT_POLICY } from './ssrf.js';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;
let server: Server;
let handler: Handler;
let base: string;
let auths: (string | undefined)[];
const JSON_H = { 'content-type': 'application/json' };
const KEY = 'super-secret-key-123456';

beforeAll(async () => {
  server = createServer((req, res) => {
    auths.push(req.headers.authorization);
    handler(req, res);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});
beforeEach(() => {
  auths = [];
  handler = (_q, res) => res.writeHead(200, JSON_H).end('[]');
});

const source = (over: Partial<SuoqSource> = {}): SuoqSource => ({
  url: `${base}/calls`,
  key: KEY,
  policy: DEV_POLICY,
  listField: '',
  ticketField: 'ticket',
  cabinetField: 'cabinet',
  timeoutMs: 1000,
  ...over,
});
const provider = (over?: Partial<SuoqSource>): QueueProvider =>
  createSuoqProvider(source(over), fetchQueue);
const errKind = (r: QueueProviderResult) => (r.kind === 'error' ? r.error.kind : 'ok');

describe('SuoqProvider contract', () => {
  it('exposes a stable id and fetchCalls()', () => {
    const p = provider();
    expect(p.id).toBe('suoq');
    expect(typeof p.fetchCalls).toBe('function');
  });

  it('valid answer: calls as {ticket, cabinet}, key only in the Bearer header', async () => {
    handler = (_q, res) =>
      res
        .writeHead(200, JSON_H)
        .end('[{"ticket":"A1","cabinet":"3"},{"ticket":"B2","cabinet":"4"}]');
    const r = await provider().fetchCalls();
    expect(r.kind).toBe('ok');
    if (r.kind !== 'ok') return;
    expect(r.calls).toEqual([
      { ticket: 'A1', cabinet: '3' },
      { ticket: 'B2', cabinet: '4' },
    ]);
    expect(r.rawCount).toBe(2);
    expect(auths).toEqual([`Bearer ${KEY}`]);
  });

  it('configurable fields: nested list and renamed fields', async () => {
    handler = (_q, res) =>
      res.writeHead(200, JSON_H).end('{"data":{"calls":[{"t":{"n":"A7"},"room":"12"}]}}');
    const r = await provider({
      listField: 'data.calls',
      ticketField: 't.n',
      cabinetField: 'room',
    }).fetchCalls();
    expect(r).toMatchObject({ kind: 'ok', calls: [{ ticket: 'A7', cabinet: '12' }] });
  });

  it('empty list is a success with no calls', async () => {
    const r = await provider().fetchCalls();
    expect(r).toMatchObject({ kind: 'ok', calls: [], rawCount: 0 });
  });

  it('broken JSON -> not_json', async () => {
    handler = (_q, res) => res.writeHead(200, JSON_H).end('{"oops": ');
    expect(errKind(await provider().fetchCalls())).toBe('not_json');
  });

  it('not an array (object without the list, a string, a number) -> bad_shape', async () => {
    for (const body of ['{"a":1}', '"text"', '42', '{"calls":{"x":1}}', 'null']) {
      handler = (_q, res) => res.writeHead(200, JSON_H).end(body);
      expect(errKind(await provider().fetchCalls())).toBe('bad_shape');
    }
    handler = (_q, res) => res.writeHead(200, JSON_H).end('{"calls":{"x":1}}');
    expect(errKind(await provider({ listField: 'calls' }).fetchCalls())).toBe('bad_shape');
  });

  it('rows with the wrong shape are skipped, not fatal', async () => {
    handler = (_q, res) =>
      res.writeHead(200, JSON_H).end('[1,null,{"ticket":"A1"},{"ticket":"A2","cabinet":"5"}]');
    const r = await provider().fetchCalls();
    expect(r).toMatchObject({ kind: 'ok', calls: [{ ticket: 'A2', cabinet: '5' }], skipped: 3 });
  });

  it('slow server -> timeout within the deadline', async () => {
    handler = () => undefined; // never answers
    const t = Date.now();
    const r = await provider({ timeoutMs: 150 }).fetchCalls();
    expect(errKind(r)).toBe('timeout');
    expect(Date.now() - t).toBeLessThan(1000);
  });

  it('401 and 403 are told apart', async () => {
    handler = (_q, res) => res.writeHead(401).end('nope');
    expect(await provider().fetchCalls()).toMatchObject({
      kind: 'error',
      error: { kind: 'unauthorized', httpStatus: 401 },
    });
    handler = (_q, res) => res.writeHead(403).end('nope');
    expect(errKind(await provider().fetchCalls())).toBe('forbidden');
  });

  it('429 keeps Retry-After; 5xx -> http_error', async () => {
    handler = (_q, res) => res.writeHead(429, { 'retry-after': '9' }).end();
    expect(await provider().fetchCalls()).toMatchObject({
      kind: 'error',
      error: { kind: 'rate_limited', retryAfterSec: 9 },
    });
    handler = (_q, res) => res.writeHead(503).end('down');
    expect(await provider().fetchCalls()).toMatchObject({
      kind: 'error',
      error: { kind: 'http_error', httpStatus: 503 },
    });
  });

  it('oversized answer -> too_large', async () => {
    handler = (_q, res) =>
      res
        .writeHead(200, JSON_H)
        .end(JSON.stringify([{ ticket: 'A', cabinet: 'x'.repeat(400_000) }]));
    expect(errKind(await provider().fetchCalls())).toBe('too_large');
  });

  it('a redirect is not followed (the key must not leave)', async () => {
    handler = (_q, res) => res.writeHead(302, { location: 'http://169.254.169.254/' }).end();
    expect(errKind(await provider().fetchCalls())).toBe('redirect');
  });

  it('the strict policy refuses http and private addresses without any request', async () => {
    expect(errKind(await provider({ policy: STRICT_POLICY }).fetchCalls())).toBe('blocked_url');
    expect(
      errKind(
        await provider({ policy: STRICT_POLICY, url: 'https://169.254.169.254/x' }).fetchCalls(),
      ),
    ).toBe('blocked_url');
    expect(
      errKind(await provider({ policy: STRICT_POLICY, url: 'https://[::1]/x' }).fetchCalls()),
    ).toBe('blocked_url');
    expect(auths).toEqual([]);
  });

  it('results never carry the key or the server text', async () => {
    handler = (_q, res) => res.writeHead(500).end(`echo ${KEY}`);
    const r = await provider().fetchCalls();
    expect(JSON.stringify(r)).not.toContain(KEY);
    expect(JSON.stringify(r)).not.toContain('echo');
  });

  it('a throwing fetcher becomes a network error, not an exception', async () => {
    const p = createSuoqProvider(source(), () => Promise.reject(new Error(`boom ${KEY}`)));
    const r = await p.fetchCalls();
    expect(r).toEqual({ kind: 'error', error: { kind: 'network' } });
  });
});

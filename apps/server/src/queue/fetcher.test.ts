// Adversarial tests of the queue fetcher: only local servers, never the real network.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fetchQueue, type QueueFetchRequest } from './fetcher.js';
import { DEV_POLICY, STRICT_POLICY } from './ssrf.js';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;
let server: Server;
let handler: Handler;
let hits: {
  auth: string | undefined;
  accept: string | undefined;
  enc: string | undefined;
  path: string;
}[];
let base: string;
const JSON_H = { 'content-type': 'application/json' };

beforeAll(async () => {
  server = createServer((req, res) => {
    hits.push({
      auth: req.headers.authorization,
      accept: req.headers.accept,
      enc: req.headers['accept-encoding'] as string | undefined,
      path: req.url ?? '',
    });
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
  hits = [];
  handler = (_req, res) => res.writeHead(200, JSON_H).end('[]');
});

const get = (over: Partial<QueueFetchRequest> = {}) =>
  fetchQueue({
    url: `${base}/calls`,
    key: 'secret-key-123',
    policy: DEV_POLICY,
    timeoutMs: 1500,
    ...over,
  });
const kind = async (over?: Partial<QueueFetchRequest>) => {
  const r = await get(over);
  return r.kind === 'ok' ? 'ok' : r.error.kind;
};

describe('normal answers', () => {
  it('returns parsed JSON and sends the key as a Bearer header only', async () => {
    handler = (_q, res) => res.writeHead(200, JSON_H).end('[{"ticket":"A1","cabinet":"3"}]');
    const r = await get({ url: `${base}/calls?clinic=5` });
    expect(r).toEqual({ kind: 'ok', json: [{ ticket: 'A1', cabinet: '3' }], httpStatus: 200 });
    expect(hits[0]).toEqual({
      auth: 'Bearer secret-key-123',
      accept: 'application/json',
      enc: 'identity',
      path: '/calls?clinic=5',
    });
  });
  it('no key = no Authorization header', async () => {
    await get({ key: null });
    expect(hits[0]!.auth).toBeUndefined();
  });
  it('accepts application/problem+json and a charset', async () => {
    handler = (_q, res) =>
      res.writeHead(200, { 'content-type': 'application/vnd.q+json; charset=utf-8' }).end('{}');
    expect(await kind()).toBe('ok');
  });
});

describe('error statuses', () => {
  it.each([
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [429, 'rate_limited'],
    [500, 'http_error'],
    [503, 'http_error'],
    [404, 'http_error'],
  ])('%i -> %s, without reading the body', async (status, expected) => {
    handler = (_q, res) => res.writeHead(status, JSON_H).end('{"secret":"leak"}');
    const r = await get();
    expect(r).toEqual({
      kind: 'error',
      error: expect.objectContaining({ kind: expected, httpStatus: status }),
    });
    expect(JSON.stringify(r)).not.toContain('leak');
  });
  it('429 carries a capped Retry-After', async () => {
    handler = (_q, res) => res.writeHead(429, { 'retry-after': '99999' }).end();
    expect(await get()).toEqual({
      kind: 'error',
      error: { kind: 'rate_limited', httpStatus: 429, retryAfterSec: 300 },
    });
    handler = (_q, res) =>
      res.writeHead(429, { 'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT' }).end();
    expect(await get()).toEqual({
      kind: 'error',
      error: { kind: 'rate_limited', httpStatus: 429 },
    });
  });
});

describe('hostile answers', () => {
  it('does NOT follow a redirect (the key must not leave) and never calls the target', async () => {
    let second = 0;
    const other = createServer((_q, res) => {
      second++;
      res.writeHead(200, JSON_H).end('[]');
    });
    await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
    const target = `http://127.0.0.1:${(other.address() as AddressInfo).port}/steal`;
    for (const status of [301, 302, 307, 308]) {
      handler = (_q, res) => res.writeHead(status, { location: target }).end();
      expect(await kind(), String(status)).toBe('redirect');
    }
    handler = (_q, res) =>
      res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' }).end();
    expect(await kind()).toBe('redirect');
    expect(second).toBe(0);
    other.close();
  });

  it('a body over the cap is cut off (declared length)', async () => {
    handler = (_q, res) => res.writeHead(200, { ...JSON_H, 'content-length': '5000000' }).end();
    expect(await kind({ maxBytes: 1000 })).toBe('too_large');
  });
  it('a body over the cap is cut off (chunked, no length, endless)', async () => {
    let sent = 0;
    handler = (_q, res) => {
      res.writeHead(200, JSON_H);
      const t = setInterval(() => {
        sent += 100_000;
        if (res.destroyed) clearInterval(t);
        else res.write('x'.repeat(100_000));
      }, 1);
      res.on('close', () => clearInterval(t));
    };
    expect(await kind({ timeoutMs: 5000 })).toBe('too_large');
    expect(sent).toBeLessThan(20_000_000);
  });
  it('refuses any Content-Encoding: a gzip bomb is never inflated', async () => {
    const bomb = gzipSync(Buffer.alloc(200_000_000, 0x20)); // 200 MB of spaces, a few hundred KB packed
    expect(bomb.length).toBeLessThan(1024 * 1024);
    handler = (_q, res) => res.writeHead(200, { ...JSON_H, 'content-encoding': 'gzip' }).end(bomb);
    expect(await kind()).toBe('not_json');
    // Even without the header the bytes are just not JSON.
    handler = (_q, res) => res.writeHead(200, JSON_H).end(bomb);
    expect(await kind()).toBe('not_json');
  });
  it.each([
    ['text/html', '<html>'],
    ['text/plain', '[]'],
    ['', '[]'],
    ['application/xml', '<a/>'],
    ['application/jsonp', '[]'],
  ])('content type %j is not JSON', async (type, body) => {
    handler = (_q, res) => res.writeHead(200, type ? { 'content-type': type } : {}).end(body);
    expect(await kind()).toBe('not_json');
  });
  it.each(['not json', '{"a":', '', '[1,2', '[]]'])('unparsable body %j', async (body) => {
    handler = (_q, res) => res.writeHead(200, JSON_H).end(body);
    expect(await kind()).toBe('not_json');
  });
  it('invalid UTF-8 and absurd nesting are errors, not crashes', async () => {
    handler = (_q, res) =>
      res.writeHead(200, JSON_H).end(Buffer.from([0x5b, 0x22, 0xff, 0xfe, 0x22, 0x5d]));
    expect(await kind()).toBe('not_json');
    const deep = '['.repeat(100_000) + ']'.repeat(100_000);
    handler = (_q, res) => res.writeHead(200, JSON_H).end(deep);
    const t0 = Date.now();
    expect(await kind()).toBe('not_json'); // refused by the depth guard, never parsed
    expect(Date.now() - t0).toBeLessThan(500);
    handler = (_q, res) =>
      res
        .writeHead(200, JSON_H)
        .end('{"a":[[["]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]"]]]}');
    expect(await kind()).toBe('ok'); // brackets inside strings do not count
  });
  it('a hanging server hits the deadline', async () => {
    handler = () => undefined;
    const t0 = Date.now();
    expect(await kind({ timeoutMs: 300 })).toBe('timeout');
    expect(Date.now() - t0).toBeLessThan(2000);
  });
  it('a slow trickle cannot outlive the ONE deadline', async () => {
    handler = (_q, res) => {
      res.writeHead(200, JSON_H);
      const t = setInterval(() => res.write(' '), 50);
      res.on('close', () => clearInterval(t));
    };
    const t0 = Date.now();
    expect(await kind({ timeoutMs: 400 })).toBe('timeout');
    expect(Date.now() - t0).toBeLessThan(2000);
  });
  it('a dropped connection is a network error', async () => {
    handler = (req) => req.socket.destroy();
    expect(await kind()).toBe('network');
  });
  it('a refused connection is a network error', async () => {
    expect(await kind({ url: 'http://127.0.0.1:1/x' })).toBe('network');
  });
  it('a key that cannot be a header value is an error, not a throw', async () => {
    expect(await kind({ key: 'bad\r\nX-Evil: 1' })).toBe('network');
  });
});

describe('limits', () => {
  it('the default cap is 256 KiB and the default deadline 5 s', async () => {
    const { QUEUE_MAX_BYTES, QUEUE_TIMEOUT_MS } = await import('./fetcher.js');
    expect(QUEUE_MAX_BYTES).toBe(256 * 1024);
    expect(QUEUE_TIMEOUT_MS).toBe(5000);
    handler = (_q, res) =>
      res.writeHead(200, JSON_H).end(JSON.stringify({ pad: 'x'.repeat(300 * 1024) }));
    expect(await kind({ timeoutMs: 3000 })).toBe('too_large');
  });
});

describe('SSRF', () => {
  const resolverTo =
    (address: string, family = 4) =>
    async () => [{ address, family }];

  it.each([
    'http://127.0.0.1/x', // http itself is not allowed in production
    'https://127.0.0.1/x',
    'https://[::1]/x',
    'https://169.254.169.254/latest/meta-data/',
    'https://10.0.0.5/x',
    'https://192.168.1.1/x',
    'https://2130706433/x',
    'https://[::ffff:169.254.169.254]/x',
    'https://localhost/x',
    'https://user:pw@example.org/x',
    'ftp://example.org/x',
    'file:///etc/passwd',
  ])('production policy refuses %s before any connection', async (url) => {
    expect(await kind({ url, policy: STRICT_POLICY })).toBe('blocked_url');
    expect(hits).toHaveLength(0);
  });

  it.each(['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.0.1', '::1'])(
    'DNS rebinding: a public-looking name resolving to %s is refused and nothing connects',
    async (addr) => {
      const r = await kind({
        url: 'https://rebind.example.org/x',
        policy: STRICT_POLICY,
        resolver: resolverTo(addr, addr.includes(':') ? 6 : 4),
      });
      expect(r).toBe('blocked_url');
      expect(hits).toHaveLength(0);
    },
  );
  it('the dev policy still refuses metadata and private names', async () => {
    expect(
      await kind({
        url: 'http://x.example.org/',
        policy: DEV_POLICY,
        resolver: resolverTo('169.254.169.254'),
      }),
    ).toBe('blocked_url');
    expect(await kind({ url: 'http://10.0.0.1/', policy: DEV_POLICY })).toBe('blocked_url');
  });
  it('a name that resolves to loopback in DEV connects to the validated address only', async () => {
    expect(
      await kind({
        url: `http://dev.example.org:${new URL(base).port}/x`,
        policy: DEV_POLICY,
        resolver: resolverTo('127.0.0.1'),
      }),
    ).toBe('ok');
  });
});

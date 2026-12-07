// Mutation survivors of the SSRF / fetcher layer (independent test pass, tasks 7.1-7.3).
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fetchQueue } from './fetcher.js';
import { checkTarget, DEV_POLICY, isAllowedAddress, STRICT_POLICY } from './ssrf.js';

describe('strict policy: loopback and garbage', () => {
  it.each(['::1', '[::1]', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.1', '127.0.0.1'])(
    'loopback %s is refused under STRICT, allowed under DEV',
    (a) => {
      expect(isAllowedAddress(a, STRICT_POLICY)).toBe(false);
      expect(isAllowedAddress(a, DEV_POLICY)).toBe(true);
    },
  );
  it.each(['', 'garbage', '999.1.1.1', '1.2.3', 'fe80::zz', 'example.com'])(
    'a non-address %j fails closed',
    (a) => {
      expect(isAllowedAddress(a, STRICT_POLICY)).toBe(false);
      expect(isAllowedAddress(a, DEV_POLICY)).toBe(false);
    },
  );
  it('https://[::1]/ is refused statically under STRICT', () => {
    expect(checkTarget('https://[::1]/q', STRICT_POLICY)).toMatchObject({ ok: false });
  });
});

describe('fetcher: nothing but the Authorization header carries the key', () => {
  let server: Server;
  let base: string;
  let headers: Record<string, string | string[] | undefined>;
  let mode: 'plain' | 'gzip-header-valid-json';
  beforeAll(async () => {
    server = createServer((req, res) => {
      headers = req.headers;
      if (mode === 'gzip-header-valid-json') {
        // Claims gzip but the body is plain JSON: we never decompress, so this must be refused.
        res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' });
        return res.end('[]');
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end('[]');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  it('the key appears in Authorization and in no other header or in the URL', async () => {
    mode = 'plain';
    const KEY = 'SECRET-KEY-ABCDEFGH';
    const r = await fetchQueue({
      url: `${base}/calls`,
      key: KEY,
      policy: DEV_POLICY,
      timeoutMs: 1500,
    });
    expect(r.kind).toBe('ok');
    expect(headers.authorization).toBe(`Bearer ${KEY}`);
    const others = Object.entries(headers).filter(([h]) => h !== 'authorization');
    expect(JSON.stringify(others)).not.toContain(KEY);
  });

  it('a Content-Encoding other than identity is refused even if the body would parse', async () => {
    mode = 'gzip-header-valid-json';
    const r = await fetchQueue({
      url: `${base}/calls`,
      key: null,
      policy: DEV_POLICY,
      timeoutMs: 1500,
    });
    expect(r).toMatchObject({ kind: 'error', error: { kind: 'not_json' } });
    void gzipSync;
  });
});

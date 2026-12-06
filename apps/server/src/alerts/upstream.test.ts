import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { QUIET, SAMPLE, startFakeUpstream, type FakeUpstream } from './fake-upstream.js';
import { createAlertsClient, MAX_BODY_BYTES } from './upstream.js';

let up: FakeUpstream;
beforeAll(async () => {
  up = await startFakeUpstream();
});
afterAll(async () => up.close());
beforeEach(() => {
  up.state.mode = 'ok';
  delete up.state.regionMode;
  delete up.state.retryAfter;
  up.state.oblasts = QUIET;
  up.state.regions = {};
  up.state.lastModified = null;
  up.requests.length = 0;
});

const client = (over: Partial<Parameters<typeof createAlertsClient>[0]> = {}) =>
  createAlertsClient({ baseUrl: up.url, token: up.state.token, timeoutMs: 400, ...over });

describe('alerts upstream client', () => {
  it('reads the by-oblast string (the v2 IoT path, Bearer header, no token in the URL)', async () => {
    up.state.oblasts = SAMPLE;
    const r = await client().oblasts();
    expect(r).toEqual({ kind: 'ok', value: SAMPLE, lastModified: null });
    expect(up.requests).toHaveLength(1);
    expect(up.requests[0]).toMatchObject({
      path: '/v2/iot/active_air_raid_alerts_by_oblast.json',
      authorization: `Bearer ${up.state.token}`,
      hadQuery: false,
    });
  });

  it('reads one region (hromada) status', async () => {
    up.state.regions = { '564': 'Y' };
    expect(await client().region('564')).toEqual({ kind: 'ok', value: 'Y', lastModified: null });
    expect(up.requests[0]!.path).toBe('/v2/iot/active_air_raid_alerts/564.json');
  });

  it('refuses a uid that is not digits without any request (it is a path segment)', async () => {
    for (const uid of ['../x', '1/2', '12?x=1', '', 'a', '1'.repeat(9)]) {
      const r = await client().region(uid);
      expect(r).toMatchObject({ kind: 'error', error: { kind: 'bad_request' } });
    }
    expect(up.requests).toHaveLength(0);
  });

  it('If-Modified-Since: a repeat gets 304 and the caller keeps its data', async () => {
    up.state.lastModified = 'Tue, 01 Dec 2026 10:00:00 GMT';
    const first = await client().oblasts();
    expect(first).toMatchObject({ kind: 'ok', lastModified: up.state.lastModified });
    const second = await client().oblasts(up.state.lastModified);
    expect(second).toEqual({ kind: 'not_modified' });
    expect(up.requests[1]!.ifModifiedSince).toBe(up.state.lastModified);
    // the data changed upstream: a new Last-Modified is a fresh 200
    up.state.lastModified = 'Tue, 01 Dec 2026 10:00:30 GMT';
    up.state.oblasts = SAMPLE;
    expect(await client().oblasts('Tue, 01 Dec 2026 10:00:00 GMT')).toMatchObject({
      kind: 'ok',
      value: SAMPLE,
    });
  });

  const err = (kind: string, extra: object = {}) => ({
    kind: 'error',
    error: { kind, ...extra },
  });

  it('401 -> unauthorized', async () => {
    up.state.mode = 'unauthorized';
    expect(await client().oblasts()).toMatchObject(err('unauthorized', { httpStatus: 401 }));
  });

  it('a wrong token is a 401 of the upstream', async () => {
    expect(await client({ token: 'another-token-0123456789' }).oblasts()).toMatchObject(
      err('unauthorized'),
    );
  });

  it('403 -> forbidden (IP blocked)', async () => {
    up.state.mode = 'forbidden';
    expect(await client().oblasts()).toMatchObject(err('forbidden', { httpStatus: 403 }));
  });

  it('429 -> rate_limited, with Retry-After when sent (capped)', async () => {
    up.state.mode = 'too_many';
    expect(await client().oblasts()).toMatchObject(err('rate_limited', { httpStatus: 429 }));
    up.state.retryAfter = 45;
    expect(await client().oblasts()).toMatchObject(err('rate_limited', { retryAfterSec: 45 }));
    up.state.retryAfter = 999_999;
    const r = await client().oblasts();
    expect(r).toMatchObject(err('rate_limited'));
    expect((r as { error: { retryAfterSec: number } }).error.retryAfterSec).toBeLessThanOrEqual(
      300,
    );
  });

  it('500 -> http_error', async () => {
    up.state.mode = 'server_error';
    expect(await client().oblasts()).toMatchObject(err('http_error', { httpStatus: 500 }));
  });

  it('no answer -> timeout (and the call returns, never hangs)', async () => {
    up.state.mode = 'hang';
    const t = Date.now();
    expect(await client({ timeoutMs: 150 }).oblasts()).toMatchObject(err('timeout'));
    expect(Date.now() - t).toBeLessThan(2000);
  });

  it('a dropped connection -> network', async () => {
    up.state.mode = 'drop';
    expect(await client().oblasts()).toMatchObject(err('network'));
  });

  it('nothing is listening -> network', async () => {
    const dead = createAlertsClient({ baseUrl: 'http://127.0.0.1:1', token: 'x'.repeat(20) });
    expect(await dead.oblasts()).toMatchObject(err('network'));
  });

  it('a body that is not JSON -> bad_response', async () => {
    up.state.mode = 'garbage';
    expect(await client().oblasts()).toMatchObject(err('bad_response'));
  });

  it.each([
    ['too short', 'RRR'],
    ['v1 letter', `A${'N'.repeat(26)}`],
  ])('JSON of the wrong shape (%s) -> bad_response', async (_n, value) => {
    up.state.mode = 'ok';
    up.state.oblasts = value;
    expect(await client().oblasts()).toMatchObject(err('bad_response'));
  });

  it('a one-character answer for a region must be R/Y/P/N', async () => {
    up.state.regions = { '5': 'X' };
    expect(await client().region('5')).toMatchObject(err('bad_response'));
  });

  it('a body over the limit -> bad_response (never held in memory)', async () => {
    up.state.mode = 'huge';
    expect(MAX_BODY_BYTES).toBe(1024 * 1024);
    expect(await client({ timeoutMs: 3000 }).oblasts()).toMatchObject(err('bad_response'));
  });

  it('the error never carries the token or the upstream text', async () => {
    up.state.mode = 'unauthorized';
    const r = await client().oblasts();
    const text = JSON.stringify(r);
    expect(text).not.toContain(up.state.token);
    expect(text).not.toContain('contact support');
  });

  it('does not follow redirects (the Authorization header must not leave)', async () => {
    const http = await import('node:http');
    const hits: string[] = [];
    const srv = http.createServer((req, res) => {
      hits.push(req.url ?? '');
      res.writeHead(302, { location: `${up.url}/v2/iot/active_air_raid_alerts_by_oblast.json` });
      res.end();
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as { port: number }).port;
    try {
      const r = await createAlertsClient({
        baseUrl: `http://127.0.0.1:${port}`,
        token: up.state.token,
        timeoutMs: 400,
      }).oblasts();
      expect(r).toMatchObject({ kind: 'error' });
      expect(up.requests).toHaveLength(0);
    } finally {
      srv.close();
    }
  });
});

// Independent verification of 6.1: the timeout must also cover a body that stalls or trickles after
// the headers were sent (a half-dead upstream/proxy), otherwise one poll cycle never returns and the
// whole poller freezes.
describe('alerts upstream client: stalled body', () => {
  async function bodyServer(trickle: boolean) {
    const http = await import('node:http');
    const srv = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('"RRR');
      if (trickle) {
        const t = setInterval(() => res.write('R'), 50);
        res.on('close', () => clearInterval(t));
      }
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as { port: number }).port;
    return {
      url: `http://127.0.0.1:${port}`,
      close: () => {
        srv.closeAllConnections();
        srv.close();
      },
    };
  }
  // `redirect: 'error'` combined with a body that is still open at ~9-10 s (the production
  // timeout) made fetch never settle in Node 22 (reproduced over https; see the 6.1 report).
  it('the real 10 s timeout also ends a stalled body (never hangs)', async () => {
    const s = await bodyServer(true);
    try {
      const c = createAlertsClient({ baseUrl: s.url, token: 'abcdefgh1234', timeoutMs: 10_000 });
      const r = await Promise.race([
        c.oblasts(),
        new Promise((res) => setTimeout(() => res('HUNG'), 14_000)),
      ]);
      expect(r).toMatchObject({ kind: 'error', error: { kind: 'timeout' } });
    } finally {
      s.close();
    }
  }, 20_000);
  for (const trickle of [false, true]) {
    it(`headers sent, then the body ${trickle ? 'trickles' : 'stalls'} -> timeout, never hangs`, async () => {
      const s = await bodyServer(trickle);
      try {
        const c = createAlertsClient({ baseUrl: s.url, token: 'abcdefgh1234', timeoutMs: 300 });
        const r = await Promise.race([
          c.oblasts(),
          new Promise((res) => setTimeout(() => res('HUNG'), 3000)),
        ]);
        expect(r).toMatchObject({ kind: 'error', error: { kind: 'timeout' } });
      } finally {
        s.close();
      }
    }, 10_000);
  }
});

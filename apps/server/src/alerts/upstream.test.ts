import type { IncomingHttpHeaders } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  FAKE_TOKEN,
  QUIET,
  SAMPLE,
  alertEntry,
  startFakeUpstream,
  type FakeUpstream,
} from './fake-upstream.js';
import { ALERTS_MAX_BODY_BYTES, REQUEST_DEADLINE_MS, createAlertsClient } from './upstream.js';

let up: FakeUpstream;
beforeAll(async () => {
  up = await startFakeUpstream();
});
afterAll(async () => up.close());
beforeEach(() => {
  up.state.mode = 'ok';
  delete up.state.retryAfter;
  up.state.alerts = QUIET;
  up.requests.length = 0;
});

const client = (over: Partial<Parameters<typeof createAlertsClient>[0]> = {}) =>
  createAlertsClient({ baseUrl: up.url, token: FAKE_TOKEN, deadlineMs: 600, ...over });

const err = (kind: string, extra: object = {}) => ({ kind: 'error', error: { kind, ...extra } });

describe('alerts upstream client (Ukraine Alarm v3)', () => {
  it('the production constants: 15 s hard deadline, 2 MiB decoded cap', () => {
    expect(REQUEST_DEADLINE_MS).toBe(15_000);
    expect(ALERTS_MAX_BODY_BYTES).toBe(2 * 1024 * 1024);
  });

  it('reads the flat list: fixed path, the key AS IS in Authorization, nothing in the URL', async () => {
    up.state.alerts = SAMPLE;
    const r = await client().alerts();
    expect(r).toMatchObject({ kind: 'ok' });
    if (r.kind !== 'ok') return;
    expect(r.snapshot.entries).toBe(3);
    // an inherited copy is flattened: 3 entries with one alert each here
    expect(r.snapshot.alerts.map((a) => a.regionId)).toEqual(['22', '47', '27']);
    expect(up.requests).toHaveLength(1);
    expect(up.requests[0]).toEqual({
      path: '/api/v3/alerts',
      authorization: FAKE_TOKEN, // exactly the key, no "Bearer "
      hadQuery: false,
      at: expect.any(Number),
    });
  });

  it('keeps the inherited district copy inside a community entry (derive collapses it)', async () => {
    up.state.alerts = [
      alertEntry('351', 'Red', {
        regionType: 'Community',
        inherited: [{ regionId: '47', level: 'Red' }],
      }),
    ];
    const r = await client().alerts();
    expect(r.kind === 'ok' && r.snapshot.alerts.map((a) => a.regionId)).toEqual(['351', '47']);
  });

  it('[] is a valid "no alerts"', async () => {
    expect(await client().alerts()).toMatchObject({
      kind: 'ok',
      snapshot: { alerts: [], entries: 0 },
    });
  });

  it('"Bearer <key>" is refused by the upstream (the key is sent as is)', async () => {
    const r = await createAlertsClient({
      baseUrl: up.url,
      token: `Bearer ${FAKE_TOKEN}`,
      deadlineMs: 600,
    }).alerts();
    expect(r).toMatchObject(err('auth', { httpStatus: 401 }));
  });

  it('401 and 403 -> auth', async () => {
    up.state.mode = 'unauthorized';
    expect(await client().alerts()).toMatchObject(err('auth', { httpStatus: 401 }));
    up.state.mode = 'forbidden';
    expect(await client().alerts()).toMatchObject(err('auth', { httpStatus: 403 }));
  });

  it('a wrong key is a 401 of the upstream', async () => {
    expect(await client({ token: 'another-key-0123456789' }).alerts()).toMatchObject(err('auth'));
  });

  it('429 -> rate_limit, Retry-After when sent (numeric, capped at 5 min); the text body is not read', async () => {
    up.state.mode = 'too_many';
    const none = await client().alerts();
    expect(none).toMatchObject(err('rate_limit', { httpStatus: 429 }));
    expect(JSON.stringify(none)).not.toContain('retryAfterSec');
    up.state.retryAfter = 60;
    expect(await client().alerts()).toMatchObject(err('rate_limit', { retryAfterSec: 60 }));
    up.state.retryAfter = 999_999;
    const r = await client().alerts();
    expect((r as { error: { retryAfterSec: number } }).error.retryAfterSec).toBe(300);
  });

  it('500 and a Cloudflare 520 HTML page -> upstream', async () => {
    up.state.mode = 'server_error';
    expect(await client().alerts()).toMatchObject(err('upstream', { httpStatus: 500 }));
    up.state.mode = 'cloudflare_html';
    expect(await client().alerts()).toMatchObject(err('upstream', { httpStatus: 520 }));
  });

  it('no answer -> timeout at the deadline (and the call returns, never hangs)', async () => {
    up.state.mode = 'hang';
    const t = Date.now();
    expect(await client({ deadlineMs: 150 }).alerts()).toMatchObject(err('timeout'));
    expect(Date.now() - t).toBeLessThan(2000);
  });

  it.each(['stall_body', 'trickle'] as const)(
    'headers sent, then the body %s -> timeout (the deadline covers the body read)',
    async (mode) => {
      up.state.mode = mode;
      const r = await Promise.race([
        client({ deadlineMs: 300 }).alerts(),
        new Promise((res) => setTimeout(() => res('HUNG'), 3000)),
      ]);
      expect(r).toMatchObject(err('timeout'));
    },
    10_000,
  );

  it('the real 15 s deadline ends a stalled body (never hangs)', async () => {
    up.state.mode = 'trickle';
    const c = createAlertsClient({ baseUrl: up.url, token: FAKE_TOKEN });
    const r = await Promise.race([
      c.alerts(),
      new Promise((res) => setTimeout(() => res('HUNG'), 19_000)),
    ]);
    expect(r).toMatchObject(err('timeout'));
  }, 25_000);

  it('a dropped connection and nothing listening -> network', async () => {
    up.state.mode = 'drop';
    expect(await client().alerts()).toMatchObject(err('network'));
    const dead = createAlertsClient({ baseUrl: 'http://127.0.0.1:1', token: 'x'.repeat(20) });
    expect(await dead.alerts()).toMatchObject(err('network'));
  });

  it.each(['garbage', 'wrong_shape', 'bad_entry'] as const)(
    'a 200 with %s -> bad_response',
    async (mode) => {
      up.state.mode = mode;
      expect(await client().alerts()).toMatchObject(err('bad_response'));
    },
  );

  it('a body over the cap -> bad_response (never held in memory)', async () => {
    up.state.mode = 'huge';
    expect(await client({ deadlineMs: 3000 }).alerts()).toMatchObject(err('bad_response'));
  });

  it('the cap counts DECODED bytes: a small gzip that expands is cut', async () => {
    up.state.mode = 'bomb';
    expect(await client({ deadlineMs: 3000 }).alerts()).toMatchObject(err('bad_response'));
  });

  it('more than 5000 entries -> bad_response', async () => {
    up.state.alerts = Array.from({ length: 5001 }, (_, i) => alertEntry(String(i + 1), 'Red'));
    expect(await client({ deadlineMs: 3000 }).alerts()).toMatchObject(err('bad_response'));
  });

  it('does not follow redirects (the key must not leave): an error, and the target is never hit', async () => {
    up.state.mode = 'redirect';
    const r = await client().alerts();
    expect(r).toMatchObject({ kind: 'error' });
    expect(up.requests.map((q) => q.path)).toEqual(['/api/v3/alerts']);
  });

  it('a redirect to ANOTHER host never receives the key', async () => {
    const http = await import('node:http');
    const hits: (string | undefined)[] = [];
    const other = http.createServer((req, res) => {
      hits.push(req.headers.authorization);
      res.end('[]');
    });
    await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
    const port = (other.address() as { port: number }).port;
    const redirector = http.createServer((_req, res) => {
      res.writeHead(307, { location: `http://127.0.0.1:${port}/x` });
      res.end();
    });
    await new Promise<void>((r) => redirector.listen(0, '127.0.0.1', r));
    try {
      const r = await createAlertsClient({
        baseUrl: `http://127.0.0.1:${(redirector.address() as { port: number }).port}`,
        token: FAKE_TOKEN,
        deadlineMs: 600,
      }).alerts();
      expect(r).toMatchObject({ kind: 'error' });
      expect(hits).toEqual([]);
    } finally {
      redirector.close();
      other.close();
    }
  });

  it('errors never carry the key or upstream text', async () => {
    for (const mode of ['unauthorized', 'too_many', 'server_error', 'garbage', 'drop'] as const) {
      up.state.mode = mode;
      const text = JSON.stringify(await client().alerts());
      expect(text).not.toContain(FAKE_TOKEN);
      expect(text).not.toContain('Unauthorized');
      expect(text).not.toContain('exceeded');
      expect(text).not.toContain('boom');
    }
  });

  it('a key that is not a valid header value fails as a typed error that does not quote it', async () => {
    const bad = 'key\nwith-newline-0123456789';
    const r = await client({ token: bad }).alerts();
    expect(r).toMatchObject({ kind: 'error' });
    expect(JSON.stringify(r)).not.toContain('with-newline');
    expect(up.requests).toHaveLength(0);
  });

  it('sends no Accept-Encoding other than identity and no cookies', async () => {
    const http = await import('node:http');
    let seen: IncomingHttpHeaders = {};
    const srv = http.createServer((req, res) => {
      seen = req.headers;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('[]');
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    try {
      await createAlertsClient({
        baseUrl: `http://127.0.0.1:${(srv.address() as { port: number }).port}`,
        token: FAKE_TOKEN,
      }).alerts();
      expect(seen['accept-encoding']).toBe('identity');
      expect(seen.accept).toBe('application/json');
      expect(seen.authorization).toBe(FAKE_TOKEN);
      expect(seen.cookie).toBeUndefined();
    } finally {
      srv.close();
    }
  });
});

// ADR 0029 rule 5: the server looks at the answer headers of the framed page, and it is an SSRF surface.
// Logic (redirects, headers) runs against a fake transport; the real transport runs against a local server.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { Resolver } from '../queue/ssrf.js';
import { DEV_POLICY, STRICT_POLICY } from '../queue/ssrf.js';
import {
  createHeadersTransport,
  createProbeGate,
  evaluateFrameHeaders,
  probeEmbed,
  type HeadersResult,
  type HeadersTransport,
} from './embed-probe.js';

const OWN = ['display.itbells.app'];
const BOARD = 'display.itbells.app';
const ALLOW = ['site.example.com', '*.clinic.org.ua'];
const input = (url: string, allow: string[] = ALLOW) => ({
  url,
  allow,
  own: OWN,
  boardHost: BOARD,
});

const ok = (headers: Record<string, string | string[]> = {}): HeadersResult => ({
  kind: 'response',
  status: 200,
  headers,
});
const redirect = (location: string, status = 302): HeadersResult => ({
  kind: 'response',
  status,
  headers: { location },
});

/** A transport answering from a script by URL; records every request. */
function scripted(answers: Record<string, HeadersResult | HeadersResult[]>) {
  const seen: string[] = [];
  const transport: HeadersTransport = async (url) => {
    seen.push(url.href);
    const a = answers[url.href];
    if (!a) return { kind: 'error', reason: 'network' };
    return Array.isArray(a) ? (a.shift() ?? { kind: 'error', reason: 'network' }) : a;
  };
  return { transport, seen };
}

describe('evaluateFrameHeaders', () => {
  const blocked = (headers: Record<string, string | string[] | undefined>) =>
    evaluateFrameHeaders(headers, BOARD);
  it('no headers, or unrelated ones: the page can be framed', () => {
    expect(blocked({})).toEqual({ blocked: false });
    expect(blocked({ 'content-type': 'text/html' })).toEqual({ blocked: false });
  });
  it.each([
    ['DENY'],
    ['deny'],
    ['SAMEORIGIN'],
    [' sameorigin '],
    ['ALLOW-FROM https://display.itbells.app'],
    ['SAMEORIGIN, DENY'],
  ])('X-Frame-Options %j blocks', (v) => {
    expect(blocked({ 'x-frame-options': v })).toMatchObject({
      blocked: true,
      reason: 'x-frame-options',
    });
  });
  it('an unknown X-Frame-Options value is ignored (a browser ignores it too)', () => {
    expect(blocked({ 'x-frame-options': 'allowall' })).toEqual({ blocked: false });
  });
  it.each([
    ["frame-ancestors 'none'"],
    ["frame-ancestors 'self'"],
    ["default-src 'self'; frame-ancestors 'self' https://other.example"],
    ['frame-ancestors https://other.example'],
    ['frame-ancestors *.other.example'],
    ['frame-ancestors'],
  ])('CSP %j blocks the board', (v) => {
    expect(blocked({ 'content-security-policy': v })).toMatchObject({
      blocked: true,
      reason: 'frame-ancestors',
    });
  });
  it.each([
    ['frame-ancestors *'],
    ['frame-ancestors https:'],
    ["frame-ancestors 'self' https://display.itbells.app"],
    ['frame-ancestors display.itbells.app'],
    ['frame-ancestors https://*.itbells.app'],
    ['frame-ancestors https://display.itbells.app:443'],
    ["default-src 'self'; script-src 'self'"],
  ])('CSP %j lets the board through', (v) => {
    expect(blocked({ 'content-security-policy': v })).toEqual({ blocked: false });
  });
  it('every policy of a list must allow it (a second policy can still forbid)', () => {
    expect(
      blocked({ 'content-security-policy': ['frame-ancestors *', "frame-ancestors 'none'"] }),
    ).toMatchObject({ blocked: true });
    expect(
      blocked({ 'content-security-policy': "frame-ancestors *, frame-ancestors 'none'" }),
    ).toMatchObject({
      blocked: true,
    });
  });
  it('report-only does not block', () => {
    expect(blocked({ 'content-security-policy-report-only': "frame-ancestors 'none'" })).toEqual({
      blocked: false,
    });
  });
});

describe('probeEmbed', () => {
  const start = 'https://site.example.com/news';
  it('ok: a 200 without forbidding headers', async () => {
    const { transport, seen } = scripted({ [start]: ok() });
    expect(await probeEmbed(input(start), { transport })).toEqual({ state: 'ok' });
    expect(seen).toEqual([start]);
  });
  it('blocked by X-Frame-Options and by CSP', async () => {
    for (const [h, reason] of [
      [{ 'x-frame-options': 'DENY' }, 'x-frame-options'],
      [{ 'content-security-policy': "frame-ancestors 'none'" }, 'frame-ancestors'],
    ] as const) {
      const { transport } = scripted({ [start]: ok(h) });
      expect(await probeEmbed(input(start), { transport })).toEqual({ state: 'blocked', reason });
    }
  });
  it('follows a redirect inside the list (relative and absolute), up to 3', async () => {
    const { transport, seen } = scripted({
      [start]: redirect('/a'),
      'https://site.example.com/a': redirect('https://www.clinic.org.ua/b', 301),
      'https://www.clinic.org.ua/b': redirect('/c', 307),
      'https://www.clinic.org.ua/c': ok(),
    });
    expect(await probeEmbed(input(start), { transport })).toEqual({ state: 'ok' });
    expect(seen).toHaveLength(4);
  });
  it('the headers of the FINAL page decide', async () => {
    const { transport } = scripted({
      [start]: redirect('/a'),
      'https://site.example.com/a': ok({ 'x-frame-options': 'SAMEORIGIN' }),
    });
    expect(await probeEmbed(input(start), { transport })).toMatchObject({ state: 'blocked' });
  });
  it('a fourth redirect is refused as unreachable', async () => {
    const { transport, seen } = scripted({
      [start]: redirect('/1'),
      'https://site.example.com/1': redirect('/2'),
      'https://site.example.com/2': redirect('/3'),
      'https://site.example.com/3': redirect('/4'),
      'https://site.example.com/4': ok(),
    });
    expect(await probeEmbed(input(start), { transport })).toEqual({
      state: 'unreachable',
      reason: 'too_many_redirects',
    });
    expect(seen).not.toContain('https://site.example.com/4');
  });
  it.each([
    ['an address off the list', 'https://evil.example.org/'],
    ['our own host', 'https://display.itbells.app/'],
    ['our registrable domain', 'https://itbells.app/'],
    ['a private ip literal', 'https://10.0.0.5/'],
    ['the metadata address', 'https://169.254.169.254/latest/meta-data'],
    ['a decimal ip', 'https://2130706433/'],
    ['a plain http hop', 'http://site.example.com/'],
    ['another port', 'https://site.example.com:8443/'],
    ['a javascript url', 'javascript:alert(1)'],
    ['userinfo', 'https://site.example.com@evil.example.org/'],
  ])('a redirect to %s is redirect_off_list and is never requested', async (_n, target) => {
    const { transport, seen } = scripted({ [start]: redirect(target) });
    const r = await probeEmbed(input(start), { transport });
    expect(r.state).toBe('redirect_off_list');
    expect(seen).toEqual([start]);
  });
  it('a redirect without a usable Location is unreachable', async () => {
    for (const answer of [
      { kind: 'response', status: 302, headers: {} } as HeadersResult,
      redirect('http://[bad'),
    ]) {
      const { transport } = scripted({ [start]: answer });
      expect((await probeEmbed(input(start), { transport })).state).toBe('unreachable');
    }
  });
  it.each([
    [404, 'http_404'],
    [500, 'http_500'],
    [204, undefined],
  ])('status %i', async (status, reason) => {
    const { transport } = scripted({ [start]: { kind: 'response', status, headers: {} } });
    const r = await probeEmbed(input(start), { transport });
    expect(r).toEqual(reason ? { state: 'unreachable', reason } : { state: 'ok' });
  });
  it.each([401, 403, 429])(
    'status %i is "could not tell", not "blocked": our request was refused, a browser may not be',
    async (status) => {
      const { transport } = scripted({ [start]: { kind: 'response', status, headers: {} } });
      expect(await probeEmbed(input(start), { transport })).toEqual({
        state: 'inconclusive',
        reason: `http_${status}`,
      });
    },
  );
  it.each(['blocked_address', 'timeout', 'network'] as const)(
    'transport error %s',
    async (reason) => {
      const transport: HeadersTransport = async () => ({ kind: 'error', reason });
      expect(await probeEmbed(input(start), { transport })).toEqual({
        state: 'unreachable',
        reason,
      });
    },
  );
  it('an invalid or off-list start address never reaches the network', async () => {
    const { transport, seen } = scripted({});
    expect((await probeEmbed(input('https://evil.example.org/'), { transport })).state).toBe(
      'unreachable',
    );
    expect(
      (
        await probeEmbed(input('https://display.itbells.app/', ['display.itbells.app']), {
          transport,
        })
      ).state,
    ).toBe('unreachable');
    expect(seen).toEqual([]);
  });
  it('the whole probe has a deadline', async () => {
    const transport: HeadersTransport = (_u, o) =>
      new Promise((resolve) =>
        setTimeout(() => resolve({ kind: 'error', reason: 'timeout' }), o.timeoutMs),
      );
    const t0 = Date.now();
    const r = await probeEmbed(input(start), { transport, hopTimeoutMs: 80, totalTimeoutMs: 120 });
    expect(r).toEqual({ state: 'unreachable', reason: 'timeout' });
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});

describe('createHeadersTransport (real sockets, local server)', () => {
  const servers: http.Server[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
  });
  async function serve(handler: http.RequestListener) {
    const s = http.createServer(handler);
    servers.push(s);
    s.closeAllConnections?.();
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    return (s.address() as AddressInfo).port;
  }
  const local = (resolver: Resolver) => createHeadersTransport({ policy: DEV_POLICY, resolver });
  const toLocal = (port: number) => (u: URL) =>
    new URL(`http://${u.hostname}:${port}${u.pathname}${u.search}`);
  const toLoopback: Resolver = async () => [{ address: '127.0.0.1', family: 4 }];

  it('reads status and headers, sends a generic request and no cookies or credentials', async () => {
    let seen: http.IncomingHttpHeaders = {};
    const port = await serve((req, res) => {
      seen = req.headers;
      res.writeHead(200, { 'x-frame-options': 'DENY', 'set-cookie': 'a=b' });
      res.end('body');
    });
    const r = await local(toLoopback)(toLocal(port)(new URL('https://site.example.com/p')), {
      timeoutMs: 2000,
    });
    expect(r).toMatchObject({
      kind: 'response',
      status: 200,
      headers: { 'x-frame-options': 'DENY' },
    });
    expect(seen.cookie).toBeUndefined();
    expect(seen.authorization).toBeUndefined();
    expect(seen.referer).toBeUndefined();
    expect(String(seen['user-agent'])).toMatch(/^MedTablo-Embed-Check\//);
    expect(seen['accept-encoding']).toBe('identity');
  });

  it('never reads the body: a server that streams forever sees the socket closed', async () => {
    let closed: () => void = () => undefined;
    const gone = new Promise<void>((r) => (closed = r));
    const port = await serve((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.write('x'.repeat(1000));
      const t = setInterval(() => res.write('y'.repeat(1000)), 20);
      res.on('close', () => {
        clearInterval(t);
        closed();
      });
    });
    const t0 = Date.now();
    const r = await local(toLoopback)(toLocal(port)(new URL('https://site.example.com/')), {
      timeoutMs: 2000,
    });
    expect(r.kind).toBe('response');
    expect(Date.now() - t0).toBeLessThan(1500);
    await gone;
  });

  it('times out on a server that never answers', async () => {
    const port = await serve(() => undefined);
    const r = await local(toLoopback)(toLocal(port)(new URL('https://site.example.com/')), {
      timeoutMs: 150,
    });
    expect(r).toEqual({ kind: 'error', reason: 'timeout' });
  });

  it('refuses a name that resolves to a private address (strict policy) and never connects', async () => {
    let hits = 0;
    const port = await serve((_q, res) => {
      hits++;
      res.end();
    });
    for (const address of [
      '10.0.0.5',
      '127.0.0.1',
      '169.254.169.254',
      '192.168.1.1',
      '::1',
      'fd00::1',
    ]) {
      const resolver: Resolver = async () => [{ address, family: address.includes(':') ? 6 : 4 }];
      const t = createHeadersTransport({
        policy: { ...STRICT_POLICY, allowHttp: true, allowedPorts: null },
        resolver,
      });
      const r = await t(toLocal(port)(new URL('https://site.example.com/')), { timeoutMs: 1000 });
      expect(r, address).toEqual({ kind: 'error', reason: 'blocked_address' });
    }
    expect(hits).toBe(0);
  });

  it('refuses an answer that mixes a public and a private address', async () => {
    const resolver: Resolver = async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.1', family: 4 },
    ];
    const t = createHeadersTransport({ policy: STRICT_POLICY, resolver });
    expect(await t(new URL('https://site.example.com/'), { timeoutMs: 1000 })).toEqual({
      kind: 'error',
      reason: 'blocked_address',
    });
  });

  it('DNS rebinding: a second answer that is private stops the redirect hop (every hop resolves again)', async () => {
    const port = await serve((req, res) => {
      if (req.url === '/start')
        res.writeHead(302, { location: 'https://www.clinic.org.ua/next' }).end();
      else res.writeHead(200).end();
    });
    // The local policy lets loopback through, so the "good" answer can be a real socket; the second one is private.
    let calls = 0;
    const resolver: Resolver = async () => {
      calls++;
      return [{ address: calls === 1 ? '127.0.0.1' : '10.0.0.9', family: 4 }];
    };
    const real = createHeadersTransport({
      policy: { ...DEV_POLICY, allowLoopback: true },
      resolver: async (h) => {
        const a = await resolver(h);
        return a;
      },
    });
    // Loopback is allowed for the first hop only through the policy; the 10.x answer is never allowed.
    const transport: HeadersTransport = (u, o) => real(toLocal(port)(u), o);
    const r = await probeEmbed(input('https://site.example.com/start'), { transport });
    expect(r).toEqual({ state: 'unreachable', reason: 'blocked_address' });
    expect(calls).toBe(2);
  });

  it('the strict policy refuses a plain http address and another port before any lookup', async () => {
    let looked = 0;
    const resolver: Resolver = async () => {
      looked++;
      return [{ address: '93.184.216.34', family: 4 }];
    };
    const t = createHeadersTransport({ policy: STRICT_POLICY, resolver });
    for (const u of ['http://site.example.com/', 'https://site.example.com:8443/']) {
      expect(await t(new URL(u), { timeoutMs: 500 })).toEqual({
        kind: 'error',
        reason: 'blocked_address',
      });
    }
    expect(looked).toBe(0);
  });
});

describe('createProbeGate', () => {
  it('at most N probes a minute per organization, then the window moves on', () => {
    let now = 0;
    const gate = createProbeGate({ perMinute: 3, parallel: 10, now: () => now });
    for (let i = 0; i < 3; i++) {
      const a = gate.acquire('org1');
      expect(a.ok).toBe(true);
      if (a.ok) a.release();
    }
    expect(gate.acquire('org1')).toEqual({ ok: false, reason: 'rate' });
    const other = gate.acquire('org2');
    expect(other.ok).toBe(true);
    now += 60_001;
    expect(gate.acquire('org1').ok).toBe(true);
  });
  it('at most N in parallel in the whole process, released slots are reusable', () => {
    const gate = createProbeGate({ perMinute: 100, parallel: 2 });
    const a = gate.acquire('a');
    const b = gate.acquire('b');
    expect(gate.acquire('c')).toEqual({ ok: false, reason: 'busy' });
    if (a.ok) a.release();
    if (a.ok) a.release(); // a double release does not free a second slot
    expect(gate.acquire('c').ok).toBe(true);
    expect(gate.acquire('d')).toEqual({ ok: false, reason: 'busy' });
    expect(b.ok).toBe(true);
  });
  it('one running check per organization; another clinic is never refused because of it', () => {
    const gate = createProbeGate({ perMinute: 100 });
    const a = gate.acquire('a');
    expect(a.ok).toBe(true);
    expect(gate.acquire('a')).toEqual({ ok: false, reason: 'busy' });
    for (let i = 0; i < 10; i++) expect(gate.acquire(`other${i}`).ok).toBe(true);
    if (a.ok) a.release();
    expect(gate.acquire('a').ok).toBe(true);
  });
  it('a refused attempt does not use up the minute', () => {
    const gate = createProbeGate({ perMinute: 2, parallel: 1 });
    const a = gate.acquire('o');
    expect(gate.acquire('o')).toEqual({ ok: false, reason: 'busy' });
    if (a.ok) a.release();
    expect(gate.acquire('o').ok).toBe(true);
  });
});

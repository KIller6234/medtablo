import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isExcluded } from './rate-limit.js';
import { pathnameOf } from './request-path.js';
import { errCode, makeKit, type Kit } from './screens/test-kit.js';

let k: Kit;
let port = 0;
beforeAll(async () => {
  k = await makeKit({
    prefix: 'rtg',
    app: { apiRateLimit: { read: 3, write: 2, windowMs: 60_000 } },
  });
  await k.app.listen({ host: '127.0.0.1', port: 0 });
  port = (k.app.server.address() as net.AddressInfo).port;
}, 600_000);
afterAll(async () => {
  await k.close();
});

/** Raw request line over a socket: fetch/inject would normalize the target. */
function raw(requestLine: string): Promise<{ status: number; headers: string; body: string }> {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1', () =>
      s.write(`${requestLine} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`),
    );
    let data = '';
    s.on('data', (c) => (data += c.toString()));
    s.on('error', reject);
    s.on('close', () => {
      const [head = '', ...rest] = data.split('\r\n\r\n');
      resolve({
        status: Number(/^HTTP\/1\.1 (\d+)/.exec(head)?.[1]),
        headers: head.toLowerCase(),
        body: rest.join(''),
      });
    });
  });
}

describe('request target', () => {
  it('pathnameOf strips the query and the authority of an absolute-form target', () => {
    expect(pathnameOf('/api/doctors?x=1')).toBe('/api/doctors');
    expect(pathnameOf('http://x/api/doctors?x=1')).toBe('/api/doctors');
    expect(pathnameOf('HTTP://x:80/api/doctors')).toBe('/api/doctors');
    expect(pathnameOf('http://x')).toBe('/');
    expect(pathnameOf('//api/doctors')).toBe('//api/doctors');
    expect(pathnameOf('/%61pi/doctors')).toBe('/api/doctors');
    expect(pathnameOf('/%zz/doctors')).toBe('/%zz/doctors');
  });

  it('absolute-form target on an admin route is refused with 400 and no-store (never routed)', async () => {
    const r = await raw('GET http://x/api/doctors');
    expect(r.status).toBe(400);
    expect(r.headers).toContain('cache-control: no-store');
    expect(JSON.parse(r.body)).toMatchObject({ error: { code: 'bad_request' } });
  });

  it('isExcluded follows the matched route, and the parsed path for unmatched requests', () => {
    const req = (url: string, route?: string) =>
      ({ url, routeOptions: { url: route } }) as Parameters<typeof isExcluded>[0];
    expect(isExcluded(req('http://x/api/doctors', '/api/doctors'))).toBe(false); // the old bug: true
    expect(isExcluded(req('http://x/api/doctors'))).toBe(false);
    expect(isExcluded(req('/api/health', '/api/health'))).toBe(true);
    expect(isExcluded(req('/api/player/state', '/api/player/state'))).toBe(true);
    expect(isExcluded(req('/api/auth/login', '/api/auth/login'))).toBe(true);
    expect(isExcluded(req('/api/auth/nope'))).toBe(false); // 404 under auth is limited
    expect(isExcluded(req('/%61pi/auth/x'))).toBe(false); // decoded: an unmatched 404 under /api/auth
    expect(isExcluded(req('/index.html'))).toBe(true);
  });

  it.each([
    ['//api/doctors', false],
    ['/API/doctors', false],
    ['/api/doctors/', true],
  ])('%s is a plain 404, never a handler', async (target, noStore) => {
    const r = await raw(`GET ${target}`);
    expect(r.status).toBe(404);
    expect(r.headers.includes('cache-control: no-store')).toBe(noStore);
  });

  it('a percent-escaped path reaches the handler and still gets no-store', async () => {
    const r = await raw('GET /%61pi/doctors');
    expect(r.status).toBe(401);
    expect(r.headers).toContain('cache-control: no-store');
    const nf = await raw('GET /%61pi/auth/x');
    expect(nf.status).toBe(404);
    expect(nf.headers).toContain('cache-control: no-store');
  });

  it('404s under /api/auth/* are counted by the global limiter', async () => {
    const ip = '10.9.0.1';
    for (let i = 0; i < 3; i++) {
      expect((await k.call('GET', '/api/auth/nope', undefined, undefined, ip)).statusCode).toBe(
        404,
      );
    }
    const r = await k.call('GET', '/api/auth/nope', undefined, undefined, ip);
    expect(r.statusCode).toBe(429);
    expect(errCode(r)).toBe('too_many_requests');
  });

  it('excluded routes stay unlimited: health and player; auth routes use their own limiter', async () => {
    for (let i = 0; i < 6; i++) {
      expect(
        (await k.call('GET', '/api/health', undefined, undefined, '10.9.0.2')).statusCode,
      ).toBe(200);
      expect((await k.player('GET', '/api/player/state', { ip: '10.9.0.2' })).statusCode).toBe(401);
      expect(
        (await k.call('GET', '/api/auth/me', undefined, undefined, '10.9.0.2')).statusCode,
      ).toBe(401);
    }
  });
});

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildApp } from './app.js';
import { loadConfig, type Config } from './config.js';
import { AppError, validate } from './http-errors.js';

const ALLOWED = 'https://admin.example.org';
const baseConfig = (over: Partial<Config> = {}): Config => ({
  ...loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', CORS_ORIGINS: ALLOWED }),
  ...over,
});

let app: FastifyInstance | undefined;

// Fastify's first start loads thousands of files; on slow filesystems (WSL /mnt/<drive>) that
// takes minutes, so pay it once here instead of inside the first test.
beforeAll(async () => {
  await (await buildApp({ config: baseConfig(), checkDb: async () => {} })).close();
}, 600_000);

afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function make(opts: Partial<Parameters<typeof buildApp>[0]> = {}) {
  app = await buildApp({ config: baseConfig(), checkDb: async () => {}, ...opts });
  return app;
}

describe('GET /api/health', () => {
  it('returns 200 with status, ISO time and db ok', async () => {
    const a = await make();
    const res = await a.inject('/api/health');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toEqual({
      status: 'ok',
      time: expect.any(String),
      db: 'ok',
      accessStatusJob: expect.objectContaining({ stale: false }),
      alerts: { status: 'no_token', hasData: false, snapshotAgeSec: null },
    });
    expect(new Date(body.time).toISOString()).toBe(body.time);
  });

  it('returns 503 without leaking the DB error when the database is down', async () => {
    const a = await make({
      checkDb: async () => {
        throw new Error('connect ECONNREFUSED 10.1.2.3:5432 password=hunter2');
      },
    });
    const res = await a.inject('/api/health');
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({
      status: 'degraded',
      time: expect.any(String),
      db: 'down',
      accessStatusJob: expect.objectContaining({ stale: false }),
      alerts: { status: 'no_token', hasData: false, snapshotAgeSec: null },
    });
    expect(res.body).not.toMatch(/ECONNREFUSED|hunter2|10\.1\.2\.3/);
  });

  it('times out a hanging DB probe and reports degraded', async () => {
    const a = await make({ checkDb: () => new Promise<void>(() => {}), dbCheckTimeoutMs: 50 });
    const res = await a.inject('/api/health');
    expect(res.statusCode).toBe(503);
    expect(res.json().db).toBe('down');
  });

  it('works against the real database (default probe)', async () => {
    // Uses the shared Prisma singleton; deliberately not disconnected here.
    const a = await buildApp({ config: baseConfig() });
    try {
      const res = await a.inject('/api/health');
      expect(res.json().db).toBe('ok');
    } finally {
      await a.close();
    }
  });
});

describe('error format', () => {
  it('404 uses the uniform error shape', async () => {
    const a = await make();
    const res = await a.inject('/api/nope');
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: { code: 'not_found', message: expect.any(String) } });
  });

  it('Zod validation failure gives 400 {error:{code,message,details}}', async () => {
    const a = await make();
    a.post('/api/_t/:id', async (req) => {
      const { id } = validate(req).params(z.object({ id: z.coerce.number().int() }));
      const body = validate(req).body(z.object({ name: z.string().min(2) }));
      const q = validate(req).query(z.object({ page: z.coerce.number().default(1) }));
      return { id, body, q };
    });
    const bad = await a.inject({ method: 'POST', url: '/api/_t/abc', payload: { name: 'x' } });
    expect(bad.statusCode).toBe(400);
    const err = bad.json().error;
    expect(err.code).toBe('validation_error');
    expect(typeof err.message).toBe('string');
    expect(err.details).toEqual([expect.objectContaining({ in: 'params', path: 'id' })]);

    const bad2 = await a.inject({ method: 'POST', url: '/api/_t/1', payload: { name: 'x' } });
    expect(bad2.json().error.details[0]).toMatchObject({ in: 'body', path: 'name' });

    const ok = await a.inject({ method: 'POST', url: '/api/_t/1?page=2', payload: { name: 'ok' } });
    expect(ok.json()).toEqual({ id: 1, body: { name: 'ok' }, q: { page: 2 } });
  });

  it('malformed JSON gives 400 in the same format', async () => {
    const a = await make();
    a.post('/api/_t', async () => ({}));
    const res = await a.inject({
      method: 'POST',
      url: '/api/_t',
      headers: { 'content-type': 'application/json' },
      payload: '{oops',
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('bad_request');
  });

  it('unexpected errors give 500 without stack or message', async () => {
    const a = await make();
    a.get('/api/_boom', async () => {
      throw new Error('secret internal detail at /srv/app.ts:12');
    });
    const res = await a.inject('/api/_boom');
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: { code: 'internal_error', message: expect.any(String) } });
    expect(res.body).not.toMatch(/secret internal|app\.ts|\bat\s+\S+:\d+/);
  });
});

describe('5xx masking', () => {
  it('keeps the status but hides message and details of AppError >= 500', async () => {
    const a = await make();
    a.get('/api/_503', async () => {
      throw new AppError(503, 'db_down', 'postgres at 10.0.0.5 refused', { host: '10.0.0.5' });
    });
    const res = await a.inject('/api/_503');
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: { code: 'internal_error', message: expect.any(String) } });
    expect(res.body).not.toMatch(/10\.0\.0\.5|db_down/);
  });
});

describe('CORS', () => {
  it('answers a PATCH preflight for an allowed origin and lists methods', async () => {
    const a = await make();
    const res = await a.inject({
      method: 'OPTIONS',
      url: '/api/health',
      headers: { origin: ALLOWED, 'access-control-request-method': 'PATCH' },
    });
    expect(res.headers['access-control-allow-origin']).toBe(ALLOWED);
    expect(res.headers['access-control-allow-methods']).toMatch(/PATCH/);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it('sends no credentials header for a disallowed origin', async () => {
    const a = await make();
    const res = await a.inject({
      url: '/api/health',
      headers: { origin: 'https://evil.example.com' },
    });
    expect(res.headers['access-control-allow-credentials']).toBeUndefined();
  });

  it('allows a listed origin with credentials', async () => {
    const a = await make();
    const res = await a.inject({ url: '/api/health', headers: { origin: ALLOWED } });
    expect(res.headers['access-control-allow-origin']).toBe(ALLOWED);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it('does not allow an unlisted origin and never uses a wildcard', async () => {
    const a = await make();
    const res = await a.inject({
      url: '/api/health',
      headers: { origin: 'https://evil.example.com' },
    });
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    const pre = await a.inject({
      method: 'OPTIONS',
      url: '/api/health',
      headers: { origin: 'https://evil.example.com', 'access-control-request-method': 'GET' },
    });
    expect(pre.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('allows no cross-origin access when CORS_ORIGINS is empty', async () => {
    const a = await make({ config: baseConfig({ corsOrigins: [] }) });
    const res = await a.inject({ url: '/api/health', headers: { origin: ALLOWED } });
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('security headers', () => {
  it('sets helmet headers', async () => {
    const a = await make();
    const h = (await a.inject('/api/health')).headers;
    expect(h['content-security-policy']).toContain("default-src 'self'");
    expect(h['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(h['x-content-type-options']).toBe('nosniff');
  });
});

describe('log redaction', () => {
  it('never prints a logo address (the address is the access key)', async () => {
    const lines: string[] = [];
    const a = await make({
      config: baseConfig({ logLevel: 'info' }),
      logStream: { write: (m) => lines.push(m) },
    });
    const address = `${'a'.repeat(64)}-${'B'.repeat(32)}`;
    for (const url of [
      `/api/player/logo/${address}`,
      `/api/player/logo/${address}?x=1`,
      `/api/player/logo/${address}/more`,
    ])
      await a.inject({ url });
    await a.inject({ method: 'DELETE', url: `/api/player/logo/${address}` }); // not a route: 404
    const all = lines.join('');
    expect(all).toContain('/api/player/logo/[Redacted]');
    expect(all).not.toContain('a'.repeat(64));
    expect(all).not.toContain('B'.repeat(32));
  });

  it('does not print authorization, cookie, password or token values', async () => {
    const lines: string[] = [];
    const a = await make({
      config: baseConfig({ logLevel: 'info' }),
      logStream: { write: (m) => lines.push(m) },
    });
    a.log.info(
      { req: { headers: { authorization: 'Bearer SECRET-A', cookie: 'sid=SECRET-B' } } },
      'x',
    );
    a.log.info(
      {
        password: 'SECRET-C',
        token: 'SECRET-D',
        apiKey: 'SECRET-E',
        body: { password: 'SECRET-F' },
      },
      'y',
    );
    a.log.info({ res: { headers: { 'set-cookie': 'sid=SECRET-G' } } }, 'z');
    await a.inject({
      url: '/api/health',
      headers: { authorization: 'Bearer SECRET-H', cookie: 'sid=SECRET-I' },
    });
    const out = lines.join('');
    expect(out).toContain('[Redacted]');
    expect(out).not.toMatch(/SECRET-[A-Q]/);
    expect(out).toContain('/api/health');
  });
});

describe('loadConfig', () => {
  const prod = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://u:p@db:5432/x',
    SESSION_SECRET: 'x'.repeat(32),
    PUBLIC_URL: 'https://tablo.example.org',
  };

  it('accepts a complete production environment', () => {
    const c = loadConfig({
      ...prod,
      PORT: '8080',
      CORS_ORIGINS: 'https://a.example, https://b.example',
    });
    expect(c.isProduction).toBe(true);
    expect(c.port).toBe(8080);
    expect(c.corsOrigins).toEqual(['https://a.example', 'https://b.example']);
  });

  it('fails in production without DATABASE_URL or SESSION_SECRET', () => {
    expect(() => loadConfig({ ...prod, DATABASE_URL: undefined })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ ...prod, SESSION_SECRET: undefined })).toThrow(/SESSION_SECRET/);
  });

  it('fails in production without PUBLIC_URL (CSRF Origin check needs it)', () => {
    expect(() => loadConfig({ ...prod, PUBLIC_URL: undefined })).toThrow(/PUBLIC_URL/);
    expect(() =>
      loadConfig({ ...prod, PUBLIC_URL: undefined, CORS_ORIGINS: 'https://a.example' }),
    ).toThrow(/PUBLIC_URL/);
  });

  it('refuses LOG_LEVEL=trace in production, allows it elsewhere, allows debug in production', () => {
    expect(() => loadConfig({ ...prod, LOG_LEVEL: 'trace' })).toThrow(
      /LOG_LEVEL.*trace.*production/,
    );
    expect(loadConfig({ ...prod, LOG_LEVEL: 'debug' }).logLevel).toBe('debug');
    expect(loadConfig({ NODE_ENV: 'development', LOG_LEVEL: 'trace' }).logLevel).toBe('trace');
  });

  it('rejects a short SESSION_SECRET without echoing it', () => {
    const run = () => loadConfig({ ...prod, SESSION_SECRET: 'short-secret' });
    expect(run).toThrow(/SESSION_SECRET/);
    expect(run).not.toThrow(/short-secret/);
  });

  it('rejects wildcard and malformed CORS origins', () => {
    expect(() => loadConfig({ ...prod, CORS_ORIGINS: '*' })).toThrow(/CORS_ORIGINS/);
    expect(() => loadConfig({ ...prod, CORS_ORIGINS: 'https://a.example/' })).toThrow(
      /CORS_ORIGINS/,
    );
  });

  it('defaults HOST to loopback in production and uses a random dev secret otherwise', () => {
    expect(loadConfig(prod).host).toBe('127.0.0.1');
    expect(loadConfig({ ...prod, HOST: '10.0.0.2' }).host).toBe('10.0.0.2');
    const a = loadConfig({});
    const b = loadConfig({});
    expect(a.sessionSecretIsEphemeral).toBe(true);
    expect(a.sessionSecret).toHaveLength(64);
    expect(a.sessionSecret).not.toBe(b.sessionSecret);
    expect(loadConfig(prod).sessionSecretIsEphemeral).toBe(false);
  });

  it('applies development defaults', () => {
    const c = loadConfig({});
    expect(c.nodeEnv).toBe('development');
    expect(c.port).toBe(3000);
    expect(c.corsOrigins).toEqual([]);
  });
});

describe('Cloudflare client IP (3.4a)', () => {
  async function loggedIp(cloudflareMode: boolean, peer: string, headers: Record<string, string>) {
    const lines: string[] = [];
    const a = await make({
      config: baseConfig({ logLevel: 'info', cloudflareMode }),
      logStream: { write: (m) => lines.push(m) },
    });
    await a.inject({ url: '/api/health', remoteAddress: peer, headers });
    const rec = lines.map((l) => JSON.parse(l)).find((r) => r.req?.url === '/api/health');
    return rec.req.remoteAddress as string;
  }

  it('uses CF-Connecting-IP when the peer is a Cloudflare edge', async () => {
    expect(await loggedIp(true, '173.245.48.7', { 'cf-connecting-ip': '203.0.113.9' })).toBe(
      '203.0.113.9',
    );
  });

  it('ignores a forged CF-Connecting-IP from a non-Cloudflare peer', async () => {
    expect(await loggedIp(true, '198.51.100.7', { 'cf-connecting-ip': '203.0.113.9' })).toBe(
      '198.51.100.7',
    );
  });

  it('ignores the header when Cloudflare mode is off', async () => {
    expect(await loggedIp(false, '173.245.48.7', { 'cf-connecting-ip': '203.0.113.9' })).toBe(
      '173.245.48.7',
    );
  });
});

describe('Cloudflare config', () => {
  it('defaults to off and parses the flag and a CIDR override', () => {
    expect(loadConfig({ NODE_ENV: 'test' }).cloudflareMode).toBe(false);
    const c = loadConfig({
      NODE_ENV: 'test',
      CLOUDFLARE_MODE: 'true',
      CLOUDFLARE_CIDRS: '1.2.3.0/24, 2001:db8::/32',
    });
    expect(c.cloudflareMode).toBe(true);
    expect(c.cloudflareCidrs).toEqual(['1.2.3.0/24', '2001:db8::/32']);
  });
});

describe('Cloudflare config strictness', () => {
  it('fails on a typo in CLOUDFLARE_MODE and accepts only true/false', () => {
    expect(() => loadConfig({ NODE_ENV: 'test', CLOUDFLARE_MODE: 'ture' })).toThrow();
    expect(() => loadConfig({ NODE_ENV: 'test', CLOUDFLARE_MODE: '1' })).toThrow();
    expect(loadConfig({ NODE_ENV: 'test', CLOUDFLARE_MODE: 'false' }).cloudflareMode).toBe(false);
    expect(loadConfig({ NODE_ENV: 'test', CLOUDFLARE_MODE: '' }).cloudflareMode).toBe(false);
  });

  it('warns once when a Cloudflare peer arrives with the mode off in production', async () => {
    const lines: string[] = [];
    const a = await make({
      config: baseConfig({ logLevel: 'warn', cloudflareMode: false, isProduction: true }),
      logStream: { write: (m) => lines.push(m) },
    });
    for (let i = 0; i < 3; i++) {
      await a.inject({ url: '/api/health', remoteAddress: '173.245.48.7' });
    }
    expect(lines.filter((l) => l.includes('from a Cloudflare address')).length).toBe(1);
  });

  it('warns at startup about a production run without Cloudflare mode and about a CIDR override', async () => {
    const lines: string[] = [];
    await make({
      config: baseConfig({
        logLevel: 'warn',
        isProduction: true,
        cloudflareMode: true,
        cloudflareCidrs: ['173.245.48.0/20'],
      }),
      logStream: { write: (m) => lines.push(m) },
    });
    expect(lines.some((l) => l.includes('CLOUDFLARE_CIDRS'))).toBe(true);
  });
});

describe('Cache-Control on /api/*', () => {
  it('sends no-store on every /api/* answer, including errors and 404', async () => {
    const a = await make();
    for (const url of ['/api/health', '/api/nope', '/api/auth/me']) {
      const res = await a.inject(url);
      expect(res.headers['cache-control'], url).toBe('no-store');
    }
  });
});

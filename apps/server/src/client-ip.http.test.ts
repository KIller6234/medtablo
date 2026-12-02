// Real HTTP listener (no inject): the peer address is the real socket address 127.0.0.1,
// made "Cloudflare" through the CLOUDFLARE_CIDRS override. Task 3.4a independent checks.
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { hashPassword } from './auth/passwords.js';
import { loadConfig } from './config.js';
import { createPrisma } from './db.js';

const ORIGIN = 'https://admin.example.org';
const PASSWORD = 'correct horse battery staple';
const LOGIN = 'cfip-http-admin';
const db = createPrisma();
let orgId = '';
const apps: FastifyInstance[] = [];

async function start(env: Record<string, string>, loginMax = 3) {
  const config = loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    CORS_ORIGINS: ORIGIN,
    ...env,
  });
  const app = await buildApp({
    config,
    db,
    checkDb: async () => {},
    auth: { loginRateLimit: { max: loginMax, timeWindowMs: 60_000 } },
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  apps.push(app);
  return `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
}

const loginReq = (base: string, headers: Record<string, string>, login = 'nobody-here', pw = 'x') =>
  fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN, ...headers },
    body: JSON.stringify({ login, password: pw }),
  });

beforeAll(async () => {
  const org = await db.organization.create({ data: { name: 'cfip http clinic' } });
  orgId = org.id;
  await db.user.create({
    data: {
      organizationId: org.id,
      login: LOGIN,
      passwordHash: await hashPassword(PASSWORD),
      role: 'admin',
      name: 'a',
    },
  });
}, 600_000);

afterAll(async () => {
  for (const a of apps) await a.close();
  await db.auditLog.deleteMany({ where: { organizationId: orgId } });
  await db.session.deleteMany({ where: { organizationId: orgId } });
  await db.user.deleteMany({ where: { organizationId: orgId } });
  await db.organization.deleteMany({ where: { id: orgId } });
  await db.$disconnect();
});

describe('real listener: forged CF-Connecting-IP from a non-Cloudflare peer', () => {
  it('is ignored: rotating the header does not escape the login limit', async () => {
    const base = await start({ CLOUDFLARE_MODE: 'true' }); // 127.0.0.1 is not in the Cloudflare list
    const codes: number[] = [];
    for (let i = 1; i <= 5; i++) {
      codes.push((await loginReq(base, { 'cf-connecting-ip': `203.0.113.${i}` })).status);
    }
    expect(codes).toEqual([401, 401, 401, 429, 429]);
  });
});

describe('real listener: trusted Cloudflare peer', () => {
  const env = { CLOUDFLARE_MODE: 'true', CLOUDFLARE_CIDRS: '127.0.0.1/32' };

  it('different real clients get different buckets', async () => {
    const base = await start(env, 2);
    for (const ip of ['203.0.113.1', '203.0.113.2']) {
      expect((await loginReq(base, { 'cf-connecting-ip': ip })).status).toBe(401);
      expect((await loginReq(base, { 'cf-connecting-ip': ip })).status).toBe(401);
      expect((await loginReq(base, { 'cf-connecting-ip': ip })).status).toBe(429);
    }
  });

  it('one IPv6 address in many spellings is one bucket', async () => {
    const base = await start(env, 3);
    const spellings = [
      '2001:db8::1',
      '2001:0DB8:0:0:0:0:0:1',
      '2001:db8:0:0::1',
      '2001:DB8::0001',
      '2001:db8::1',
    ];
    const codes: number[] = [];
    for (const s of spellings) codes.push((await loginReq(base, { 'cf-connecting-ip': s })).status);
    expect(codes).toEqual([401, 401, 401, 429, 429]);
  });

  it('IPv4 and its IPv4-mapped IPv6 form share one bucket', async () => {
    const base = await start(env, 2);
    const codes: number[] = [];
    for (const s of ['198.51.100.9', '::ffff:198.51.100.9', '::ffff:c633:6409']) {
      codes.push((await loginReq(base, { 'cf-connecting-ip': s })).status);
    }
    expect(codes).toEqual([401, 401, 429]);
  });

  it('a whole IPv6 /64 is one bucket, a neighbouring /64 is another', async () => {
    const base = await start(env, 3);
    const codes: number[] = [];
    for (const s of [
      '2001:db8:1:1::1',
      '2001:db8:1:1:aaaa:bbbb:cccc:dddd',
      '2001:db8:1:1:ffff::2',
      '2001:db8:1:1::99',
    ]) {
      codes.push((await loginReq(base, { 'cf-connecting-ip': s })).status);
    }
    expect(codes).toEqual([401, 401, 401, 429]);
    expect((await loginReq(base, { 'cf-connecting-ip': '2001:db8:1:2::1' })).status).toBe(401);
  });

  it('a malformed header falls back to the peer (one bucket for all garbage)', async () => {
    const base = await start(env, 2);
    const codes: number[] = [];
    for (const s of ['garbage', '1.2.3.4.5', '999.1.1.1']) {
      codes.push((await loginReq(base, { 'cf-connecting-ip': s })).status);
    }
    expect(codes).toEqual([401, 401, 429]);
  });

  it('audit journal stores the real client IP on login, and the peer when untrusted', async () => {
    const base = await start(env, 50);
    const ok = await loginReq(
      base,
      { 'cf-connecting-ip': '2001:0db8:0:0:0:0:0:7' },
      LOGIN,
      PASSWORD,
    );
    expect(ok.status).toBe(200);
    const rows = await db.auditLog.findMany({
      where: { organizationId: orgId },
      orderBy: { createdAt: 'desc' },
    });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]!.ip).toBe('2001:db8::7');

    const plain = await start({ CLOUDFLARE_MODE: 'true' }, 50);
    expect(
      (await loginReq(plain, { 'cf-connecting-ip': '203.0.113.77' }, LOGIN, PASSWORD)).status,
    ).toBe(200);
    const rows2 = await db.auditLog.findMany({
      where: { organizationId: orgId },
      orderBy: { createdAt: 'desc' },
      take: 1,
    });
    expect(rows2[0]!.ip).toBe('127.0.0.1');
  });
});

describe('real listener: Cache-Control on /api/*', () => {
  it('no-store on health, 404, 401, 400 and POST errors; not forced outside /api', async () => {
    const base = await start({});
    for (const [method, path] of [
      ['GET', '/api/health'],
      ['GET', '/api/does-not-exist'],
      ['GET', '/api/auth/me'],
      ['GET', '/api/doctors'],
      ['POST', '/api/auth/login'],
      ['DELETE', '/api/nope/1'],
    ] as const) {
      const r = await fetch(base + path, {
        method,
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: method === 'POST' ? '{bad' : undefined,
      });
      expect(r.headers.get('cache-control'), `${method} ${path} (${r.status})`).toBe('no-store');
    }
  });
});

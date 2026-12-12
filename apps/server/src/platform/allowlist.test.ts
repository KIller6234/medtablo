// IP allowlist of the superadmin (P1.15, СА-7, ADR 0024): only /api/platform/* is guarded; the
// address comes from the one resolver of the app (Cloudflare header only from Cloudflare ranges).
import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { createPrisma } from '../db.js';
import { broadEntries } from './allowlist.js';
import { registerPlatform } from './index.js';
import { errCode, makePlatformKit, PLATFORM_ORIGIN, type PlatformKit } from './test-kit.js';

const LIST = '203.0.113.0/24, 2001:db8::/32';
const CF_PEER = '173.245.48.10'; // inside the Cloudflare ranges
const created: PlatformKit[] = [];
const make = async (env: Record<string, string>, prefix: string) => {
  const kit = await makePlatformKit({ prefix, env });
  await cleanRows(kit);
  created.push(kit);
  return kit;
};
const cleanRows = async (kit: PlatformKit) =>
  void (await kit.db.auditLog.deleteMany({ where: { actor: 'ip-allowlist' } }));
afterEach(async () => {
  while (created.length) {
    const kit = created.pop()!;
    await cleanRows(kit);
    await kit.close();
  }
});

const call = (
  kit: PlatformKit,
  ip: string,
  o: { url?: string; headers?: Record<string, string> } = {},
) =>
  kit.app.inject({
    method: 'GET',
    url: o.url ?? '/api/platform/auth/me',
    remoteAddress: ip,
    headers: { origin: PLATFORM_ORIGIN, ...o.headers },
  });

const denied = (k: PlatformKit) =>
  k.db.auditLog.findMany({
    where: { action: 'platform.ip_denied', actor: 'ip-allowlist' },
    orderBy: { createdAt: 'asc' },
  });

describe('PLATFORM_IP_ALLOWLIST configuration', () => {
  it('is empty (off) by default and parses a comma-separated CIDR list', () => {
    expect(loadConfig({}).platformIpAllowlist).toEqual([]);
    expect(
      loadConfig({ PLATFORM_IP_ALLOWLIST: ' 203.0.113.0/24 , 2001:db8::/32 ,' })
        .platformIpAllowlist,
    ).toEqual(['203.0.113.0/24', '2001:db8::/32']);
  });

  it('a bare address is a single host (/32 or /128)', () => {
    expect(
      loadConfig({ PLATFORM_IP_ALLOWLIST: '198.51.100.7, 2001:db8::1' }).platformIpAllowlist,
    ).toEqual(['198.51.100.7/32', '2001:db8::1/128']);
  });

  it.each([
    '10.0.0.0/33',
    'not-an-ip',
    '203.0.113.0/',
    '0.0.0.0/0',
    '::/0',
    '999.1.1.1/24',
    '2001:db8::/200',
  ])('refuses %s at start with a readable error', (bad) => {
    expect(() => loadConfig({ PLATFORM_IP_ALLOWLIST: `203.0.113.0/24,${bad}` })).toThrow(
      /PLATFORM_IP_ALLOWLIST/,
    );
  });
});

describe('the guard', () => {
  it('an empty list changes nothing', async () => {
    const kit = await make({}, 'al-empty');
    expect((await call(kit, '198.51.100.1')).statusCode).toBe(401);
    expect(await denied(kit)).toHaveLength(0);
  });

  it('IPv4 inside and outside the CIDR; IPv6 inside and outside; IPv4-mapped IPv6', async () => {
    const kit = await make({ PLATFORM_IP_ALLOWLIST: LIST }, 'al-cidr');
    expect((await call(kit, '203.0.113.1')).statusCode).toBe(401);
    expect((await call(kit, '203.0.113.254')).statusCode).toBe(401);
    expect((await call(kit, '203.0.114.1')).statusCode).toBe(403);
    expect((await call(kit, '203.0.112.255')).statusCode).toBe(403);
    expect((await call(kit, '2001:db8::1')).statusCode).toBe(401);
    expect((await call(kit, '2001:db8:ffff::1')).statusCode).toBe(401);
    expect((await call(kit, '2001:db9::1')).statusCode).toBe(403);
    expect((await call(kit, '::ffff:203.0.113.7')).statusCode).toBe(401);
    expect((await call(kit, '::ffff:198.51.100.7')).statusCode).toBe(403);
  });

  it('refuses with 403 and a fixed body that does not reveal the list', async () => {
    const kit = await make({ PLATFORM_IP_ALLOWLIST: LIST }, 'al-body');
    const res = await call(kit, '198.51.100.1');
    expect(res.statusCode).toBe(403);
    expect(errCode(res)).toBe('ip_not_allowed');
    expect(res.body).not.toMatch(/203\.0\.113|2001:db8|198\.51\.100/);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('guards every platform address, the sign-in and the setup page included, and unknown ones', async () => {
    const kit = await make({ PLATFORM_IP_ALLOWLIST: LIST }, 'al-all');
    for (const [method, url] of [
      ['POST', '/api/platform/auth/login'],
      ['GET', '/api/platform/setup/state'],
      ['GET', '/api/platform/clients'],
      ['GET', '/api/platform/nothing-here'],
      ['GET', '/api/%70latform/clients'],
      ['OPTIONS', '/api/platform/clients'],
    ] as const) {
      const res = await kit.app.inject({
        method,
        url,
        remoteAddress: '198.51.100.1',
        headers: { origin: PLATFORM_ORIGIN },
        ...(method === 'POST' ? { payload: {} } : {}),
      });
      expect(res.statusCode, `${method} ${url}`).toBe(403);
    }
  });

  it('does not touch the client API, the player or the health check', async () => {
    const kit = await make({ PLATFORM_IP_ALLOWLIST: LIST }, 'al-other');
    expect((await call(kit, '198.51.100.1', { url: '/api/health' })).statusCode).toBe(200);
    expect((await call(kit, '198.51.100.1', { url: '/api/auth/me' })).statusCode).toBe(401);
  });

  it('a request from an allowed address works end to end (sign-in)', async () => {
    const kit = await make({ PLATFORM_IP_ALLOWLIST: LIST }, 'al-login');
    const user = await kit.user('owner');
    kit.advance(30_000);
    const res = await kit.login(
      { email: user.email, password: 'correct horse battery staple', code: kit.code(user) },
      { ip: '203.0.113.9' },
    );
    expect(res.statusCode).toBe(200);
  });
});

describe('the address comes from the shared resolver', () => {
  it('a forged CF-Connecting-IP from a non-Cloudflare peer is ignored', async () => {
    const kit = await make({ PLATFORM_IP_ALLOWLIST: LIST, CLOUDFLARE_MODE: 'true' }, 'al-forge');
    const res = await call(kit, '198.51.100.9', { headers: { 'cf-connecting-ip': '203.0.113.5' } });
    expect(res.statusCode).toBe(403);
    const rows = await denied(kit);
    expect(rows.at(-1)?.ip).toBe('198.51.100.9');
  });

  it('behind Cloudflare the real client address decides', async () => {
    const kit = await make({ PLATFORM_IP_ALLOWLIST: LIST, CLOUDFLARE_MODE: 'true' }, 'al-cf');
    expect(
      (await call(kit, CF_PEER, { headers: { 'cf-connecting-ip': '203.0.113.5' } })).statusCode,
    ).toBe(401);
    expect(
      (await call(kit, CF_PEER, { headers: { 'cf-connecting-ip': '198.51.100.5' } })).statusCode,
    ).toBe(403);
    // A malformed or missing header falls back to the Cloudflare edge address, which is not listed.
    expect((await call(kit, CF_PEER, { headers: { 'cf-connecting-ip': 'junk' } })).statusCode).toBe(
      403,
    );
    expect((await call(kit, CF_PEER)).statusCode).toBe(403);
  });

  it('without CLOUDFLARE_MODE the header is never trusted, even from a Cloudflare peer', async () => {
    const kit = await make({ PLATFORM_IP_ALLOWLIST: LIST }, 'al-nocf');
    const res = await call(kit, CF_PEER, { headers: { 'cf-connecting-ip': '203.0.113.5' } });
    expect(res.statusCode).toBe(403);
  });
});

describe('the audit of refusals', () => {
  it('writes one row per address and 10 minutes, not one per request', async () => {
    const kit = await make({ PLATFORM_IP_ALLOWLIST: LIST }, 'al-audit');
    for (let i = 0; i < 20; i++) await call(kit, '198.51.100.21');
    expect(await denied(kit)).toHaveLength(1);
    await call(kit, '198.51.100.22');
    expect(await denied(kit)).toHaveLength(2);
    kit.advance(10 * 60_000 + 1);
    await call(kit, '198.51.100.21');
    const rows = await denied(kit);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      actorType: 'system',
      organizationId: null,
      ip: '198.51.100.21',
      entity: 'platform',
    });
  });

  it('an IPv6 /64 is one address for the throttle', async () => {
    const kit = await make({ PLATFORM_IP_ALLOWLIST: LIST }, 'al-v6');
    for (let i = 1; i <= 5; i++) await call(kit, `2a00:1450:4001:810::${i}`);
    expect(await denied(kit)).toHaveLength(1);
  });

  it('a flood from many addresses is capped, and the row holds no query string or body', async () => {
    const kit = await make({ PLATFORM_IP_ALLOWLIST: LIST }, 'al-cap');
    for (let i = 1; i <= 80; i++) {
      await call(kit, `198.51.${i}.1`, { url: '/api/platform/clients?token=SECRET123' });
    }
    const rows = await denied(kit);
    expect(rows.length).toBeLessThanOrEqual(30);
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain('SECRET123');
  });

  it('the refusal is logged once per audited row without the list', async () => {
    const kit = await make({ PLATFORM_IP_ALLOWLIST: LIST }, 'al-log');
    await call(kit, '198.51.100.31');
    await call(kit, '198.51.100.31');
    const lines = kit.logs.filter((l) => l.includes('platform ip allowlist'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toMatch(/203\.0\.113|2001:db8/);
  });
});

describe('mapped IPv6 entries', () => {
  it('has a readable message that names the IPv4 form', () => {
    expect(() => loadConfig({ PLATFORM_IP_ALLOWLIST: '::ffff:203.0.113.7/128' })).toThrow(
      /IPv4-mapped.*IPv4 form/,
    );
  });
});

describe('journal path of a refusal', () => {
  it('keeps printable ASCII only: Unicode and bidi characters become "?"', async () => {
    const kit = await make({ PLATFORM_IP_ALLOWLIST: LIST }, 'al-path');
    await call(kit, '198.51.100.41', { url: '/api/platform/%D0%BA%E2%80%AE-x' });
    const [row] = await denied(kit);
    const path = (row?.details as { path: string }).path;
    expect(path).toBe('/api/platform/??-x');
    expect(path).toMatch(/^[\x20-\x7e]*$/);
    expect(kit.logs.join('')).not.toMatch(/[\u202e\u043a]/);
  });

  it('a matched route is journaled as its pattern, not the concrete address', async () => {
    const kit = await make({ PLATFORM_IP_ALLOWLIST: LIST }, 'al-pattern');
    await call(kit, '198.51.100.42', { url: '/api/platform/clients/abc123' });
    const [row] = await denied(kit);
    expect((row?.details as { path: string }).path).toBe('/api/platform/clients/:id');
  });
});

describe('startup warnings', () => {
  const start = async (env: Record<string, string>) => {
    const lines: string[] = [];
    const app = Fastify({
      logger: { level: 'warn', stream: { write: (m: string) => void lines.push(m) } },
    });
    const db = createPrisma();
    await registerPlatform(app, {
      config: loadConfig({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://x:y@127.0.0.1:1/z',
        SESSION_SECRET: 'session-secret-session-secret-session-123',
        PUBLIC_URL: 'https://app.example.org',
        PLATFORM_KEY_SECRET: 'platform-key-secret-platform-key-secret-1',
        PLATFORM_ORIGINS: PLATFORM_ORIGIN,
        ...env,
      }),
      db,
      clock: Date.now,
      clientIp: () => '203.0.113.1',
      purgeOnStart: false,
    });
    await app.close();
    await db.$disconnect();
    return lines.join('');
  };

  it('warns when the allowlist is set in production without CLOUDFLARE_MODE', async () => {
    const out = await start({ PLATFORM_IP_ALLOWLIST: LIST });
    expect(out).toMatch(/CLOUDFLARE_MODE is off/);
    expect(await start({ PLATFORM_IP_ALLOWLIST: LIST, CLOUDFLARE_MODE: 'true' })).not.toMatch(
      /CLOUDFLARE_MODE is off/,
    );
    expect(await start({})).not.toMatch(/CLOUDFLARE_MODE is off/);
  });

  it('warns about very wide entries and only about them', async () => {
    const out = await start({
      PLATFORM_IP_ALLOWLIST: '10.0.0.0/8,203.0.113.0/24,2001::/16',
      CLOUDFLARE_MODE: 'true',
    });
    expect(out).toContain('10.0.0.0/8');
    expect(out).toContain('2001::/16');
    expect(out).not.toContain('203.0.113.0/24');
  });

  it('broadEntries: IPv4 below /16 and IPv6 below /32', () => {
    expect(broadEntries(['10.0.0.0/15', '10.0.0.0/16', '2001:db8::/31', '2001:db8::/32'])).toEqual([
      '10.0.0.0/15',
      '2001:db8::/31',
    ]);
  });
});

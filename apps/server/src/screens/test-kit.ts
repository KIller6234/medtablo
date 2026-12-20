// Shared helpers of the screens tests (not a test file): app with a controllable clock, users of
// two organizations, a player stand-in. Every kit uses its own login prefix and organizations.
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { expect } from 'vitest';
import { buildApp, type BuildAppOptions } from '../app.js';
import { hashPassword } from '../auth/passwords.js';
import { loadConfig } from '../config.js';
import { createPrisma, type PrismaClient } from '../db.js';

export const ORIGIN = 'https://admin.example.org';
const PASSWORD = 'correct horse battery staple';
export const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
export const START = Date.UTC(2026, 0, 5, 12, 0, 0);

export function makeClock(start = START) {
  let now = start;
  return {
    now: () => now,
    advance(ms: number) {
      now += ms;
    },
    set(v: number) {
      now = v;
    },
  };
}
export type Clock = ReturnType<typeof makeClock>;

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export interface Kit {
  app: FastifyInstance;
  db: PrismaClient;
  clock: Clock;
  ids: { org: string; other: string };
  logs: string[];
  /** Admin-side call with a session cookie of `who` (or none). */
  call(method: Method, url: string, who?: string, payload?: unknown, ip?: string): Promise<Res>;
  /** Player-side call: optional Bearer token, no cookie, no Origin unless given. */
  player(
    method: Method,
    url: string,
    opts?: {
      token?: string;
      payload?: unknown;
      ip?: string;
      headers?: Record<string, string | undefined>;
      /**
       * Bump the versions of the kit's organizations before a state read. Only for tests whose
       * data was written through the plain `db` client (it has no tenant hook, so the cache would
       * not know). Default: the cache is REAL, so a route that forgets the hook fails its test.
       */
      bumpFirst?: boolean;
    },
  ): Promise<Res>;
  /** POST /api/player/pair/request, returns { code, token }. */
  request(ip?: string): Promise<{ code: string; token: string; res: Res }>;
  /** request + admin pair; returns the new screen with its token. */
  pairScreen(name?: string, floorId?: string | null): Promise<{ id: string; token: string }>;
  floor(number: number, organizationId?: string): Promise<string>;
  login(who: string): Promise<string>;
  reset(): Promise<void>;
  close(): Promise<void>;
}
type Res = Awaited<ReturnType<FastifyInstance['inject']>>;

export const errCode = (r: { json(): unknown }) =>
  (r.json() as { error: { code: string } }).error.code;

export interface KitOptions {
  prefix: string;
  /** Keep the production rate-limit defaults (the kit raises the limit so other tests are not throttled). */
  productionRateLimit?: boolean;
  app?: Partial<BuildAppOptions>;
  logLevel?: string;
  clock?: Clock;
  /** Reuse a database client / organizations of another kit (restart simulation). */
  shared?: Pick<Kit, 'db' | 'ids'>;
}

export async function makeKit(o: KitOptions): Promise<Kit> {
  const clock = o.clock ?? makeClock();
  const logs: string[] = [];
  const db = o.shared?.db ?? createPrisma(undefined, { poolMax: 30, maxWaitMs: 15_000 });
  const app = await buildApp({
    config: loadConfig({
      NODE_ENV: 'test',
      LOG_LEVEL: o.logLevel ?? 'silent',
      CORS_ORIGINS: ORIGIN,
      QUEUE_ALLOW_LOCAL: 'true',
    }),
    db,
    checkDb: async () => {},
    clock: clock.now,
    logStream: { write: (m: string) => void logs.push(m) },
    auth: {
      loginRateLimit: { max: 1000, timeWindowMs: 60_000 },
      authRateLimit: { max: 1000, timeWindowMs: 60_000 },
    },
    ...(o.productionRateLimit ? {} : { apiRateLimit: { read: 1_000_000, write: 1_000_000 } }), // the global limit has its own tests
    ...o.app,
  });
  const L = (k: string) => `${o.prefix}-${k}`;
  const ids = o.shared?.ids ?? { org: '', other: '' };
  const cookies: Record<string, string> = {};

  async function login(who: string): Promise<string> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { login: L(who), password: PASSWORD },
      headers: { origin: ORIGIN },
    });
    expect(res.statusCode).toBe(200);
    const c = ([] as string[]).concat(res.headers['set-cookie'] as string | string[])[0]!;
    cookies[who] = c.split(';')[0]!;
    return cookies[who];
  }

  if (!o.shared) {
    ids.org = (await db.organization.create({ data: { name: `${o.prefix} clinic` } })).id;
    ids.other = (await db.organization.create({ data: { name: `${o.prefix} other` } })).id;
    const passwordHash = await hashPassword(PASSWORD);
    const users = [
      ['admin', ids.org, 'admin'],
      ['admin2', ids.org, 'admin'],
      ['editor', ids.org, 'editor'],
      ['viewer', ids.org, 'viewer'],
      ['other', ids.other, 'admin'],
    ] as const;
    for (const [key, organizationId, role] of users) {
      await db.user.create({ data: { organizationId, login: L(key), passwordHash, role } });
    }
  }
  for (const k of ['admin', 'admin2', 'editor', 'viewer', 'other']) await login(k);

  // The journal row is written after the answer is sent: wait for it so tests never read too early.
  const settled = async <T>(res: Promise<T>): Promise<T> => {
    const r = await res;
    await app.auditIdle();
    return r;
  };
  const call: Kit['call'] = (method, url, who, payload, ip) =>
    settled(
      app.inject({
        method,
        url,
        headers: { origin: ORIGIN, ...(who ? { cookie: cookies[who]! } : {}) },
        ...(payload !== undefined ? { payload: payload as object } : {}),
        ...(ip ? { remoteAddress: ip } : {}),
      }),
    );

  const player: Kit['player'] = (method, url, opts = {}) => {
    if (opts.bumpFirst && url.startsWith('/api/player/state')) {
      for (const id of [ids.org, ids.other]) app.changes.versions.bump(id);
    }
    return settled(
      app.inject({
        method,
        url,
        headers: {
          ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
          ...opts.headers,
        },
        ...(opts.payload !== undefined ? { payload: opts.payload as object } : {}),
        ...(opts.ip ? { remoteAddress: opts.ip } : {}),
      }),
    );
  };

  const request: Kit['request'] = async (ip) => {
    const res = await player('POST', '/api/player/pair/request', {
      payload: { client: 'browser', v: '1.0.0' },
      ...(ip ? { ip } : {}),
    });
    const body = res.json() as { code?: string; token?: string };
    return { code: body.code ?? '', token: body.token ?? '', res };
  };

  const orgs = () => ({ organizationId: { in: [ids.org, ids.other] } });
  return {
    app,
    db,
    clock,
    ids,
    logs,
    call,
    player,
    request,
    login,
    async floor(number, organizationId = ids.org) {
      return (await db.floor.create({ data: { organizationId, number } })).id;
    },
    async pairScreen(name = 'Екран', floorId = null) {
      const { code, token } = await request();
      const res = await call('POST', '/api/screens/pair', 'admin', { code, name, floorId });
      expect(res.statusCode).toBe(201);
      return { id: (res.json() as { id: string }).id, token };
    },
    async reset() {
      // Plain-db wipes below bypass the tenant hook: drop what the state cache may hold.
      for (const id of [ids.org, ids.other]) app.changes.versions.bump(id);
      clock.advance(2 * 3_600_000); // every throttle window of the previous test is over
      await db.auditLog.deleteMany({ where: orgs() });
      await db.screen.deleteMany({ where: orgs() });
      await db.floor.deleteMany({ where: orgs() });
    },
    async close() {
      // Nothing may still be scheduled for publishing when a suite ends (a leak between tests).
      app.changes.publisher.flush();
      expect(app.changes.publisher.pendingCount()).toBe(0);
      await app.close();
      if (o.shared) return;
      await db.auditLog.deleteMany({ where: orgs() });
      await db.session.deleteMany({ where: orgs() });
      await db.invitation.deleteMany({ where: orgs() });
      await db.passwordResetToken.deleteMany({ where: orgs() });
      await db.user.deleteMany({ where: orgs() });
      await db.screen.deleteMany({ where: orgs() });
      await db.screenGroup.deleteMany({ where: orgs() });
      await db.floor.deleteMany({ where: orgs() });
      await db.organization.deleteMany({ where: { id: { in: [ids.org, ids.other] } } });
      await db.$disconnect();
    },
  };
}

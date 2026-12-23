// Shared helpers of the platform tests (not a test file): an app with a controllable clock, platform
// users with known TOTP secrets, and cleanup of the immutable platform journal rows.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { expect } from 'vitest';
import { purgeAuditLog } from '../../../../tests/support/purge-platform-audit.js';
import { buildApp, type BuildAppOptions } from '../app.js';
import { hashPassword } from '../auth/passwords.js';
import { loadConfig } from '../config.js';
import { createPrisma, type PrismaClient } from '../db.js';
import type { PlatformRole } from '../generated/prisma/client.js';
import { totpCode, totpStep } from './totp.js';
import { createTotpVault } from './vault.js';

export const PLATFORM_ORIGIN = 'https://super.example.org';
export const CLIENT_ORIGIN = 'https://admin.example.org';
export const PASSWORD = 'correct horse battery staple';
export const KEY_SECRET = 'platform-key-secret-platform-key-secret-1';
export const START = Date.UTC(2026, 11, 8, 10, 0, 0);

type Res = Awaited<ReturnType<FastifyInstance['inject']>>;
export const errCode = (r: Res) => (r.json() as { error: { code: string } }).error.code;
export const cookieOf = (r: Res): string =>
  ([] as string[]).concat(r.headers['set-cookie'] ?? [])[0]?.split(';')[0] ?? '';

export interface TestUser {
  id: string;
  email: string;
  secret: Buffer;
}

export interface PlatformKit {
  app: FastifyInstance;
  db: PrismaClient;
  logs: string[];
  now(): number;
  advance(ms: number): void;
  user(name: string, role?: PlatformRole, partnerId?: string): Promise<TestUser>;
  /** A partner made directly in the database (removed by close()); the quota is zero unless given. */
  partner(
    name: string,
    over?: Partial<{
      maxClients: number;
      maxAccesses: number;
      rateBp: number;
      rateKind: 'discount' | 'commission';
      status: 'active' | 'suspended';
    }>,
  ): Promise<string>;
  email(name: string): string;
  code(user: TestUser, stepOffset?: number): string;
  login(
    body: { email: string; password: string; code: string },
    extra?: { origin?: string | null; ip?: string; cookie?: string },
  ): Promise<Res>;
  /** Signs the user in with a fresh code (moves the clock one step first). */
  session(user: TestUser): Promise<string>;
  /** Posts a step-up code of the next time step (moves the clock one step first). */
  stepUpRaw(cookie: string, code: string): Promise<Res>;
  /** The step-up of ADR 0038 with a good code: the session may do sensitive actions for 5 minutes. */
  stepUp(user: TestUser, cookie: string): Promise<void>;
  close(): Promise<void>;
}

export interface PlatformKitOptions {
  prefix: string;
  env?: Record<string, string>;
  app?: Partial<BuildAppOptions>;
}

export async function makePlatformKit(o: PlatformKitOptions): Promise<PlatformKit> {
  let now = START;
  const logs: string[] = [];
  const db = createPrisma();
  const app = await buildApp({
    config: loadConfig({
      NODE_ENV: 'test',
      LOG_LEVEL: 'info',
      CORS_ORIGINS: CLIENT_ORIGIN,
      PLATFORM_ORIGINS: PLATFORM_ORIGIN,
      PLATFORM_KEY_SECRET: KEY_SECRET,
      ...o.env,
    }),
    db,
    checkDb: async () => {},
    clock: () => now,
    logStream: { write: (m: string) => void logs.push(m) },
    apiRateLimit: { read: 1_000_000, write: 1_000_000 },
    ...o.app,
    platform: {
      loginRateLimit: { max: 1000, timeWindowMs: 60_000 },
      rateLimit: { max: 10_000, timeWindowMs: 60_000 },
      ...o.app?.platform,
    },
  });
  await app.ready();
  const vault = createTotpVault(KEY_SECRET);
  const emails: string[] = [];
  const partnerIds: string[] = [];
  const email = (name: string) => {
    const value = `${o.prefix}-${name}@platform.test`;
    if (!emails.includes(value)) emails.push(value);
    return value;
  };
  let passwordHash: string | undefined;

  const kit: PlatformKit = {
    app,
    db,
    logs,
    now: () => now,
    advance: (ms) => void (now += ms),
    email,
    async partner(name, over = {}) {
      const id = randomUUID();
      await db.partner.create({
        data: {
          id,
          name: `${o.prefix}-${name}-${id.slice(0, 6)}`,
          createdBy: 'test',
          ...over,
          ...(over.status === 'suspended' ? { suspendedAt: new Date() } : {}),
        },
      });
      partnerIds.push(id);
      return id;
    },
    async user(name, role = 'owner', partnerId) {
      const id = randomUUID();
      const secret = Buffer.from(randomUUID().replaceAll('-', ''), 'hex');
      passwordHash ??= await hashPassword(PASSWORD);
      await db.platformUser.create({
        data: {
          id,
          email: email(name),
          name,
          role,
          canImpersonate: role === 'owner',
          ...(partnerId ? { partnerId } : {}),
          passwordHash,
          totpSecretEnc: vault.encrypt(id, secret),
        },
      });
      return { id, email: email(name), secret };
    },
    code: (user, stepOffset = 0) => totpCode(user.secret, totpStep(now) + stepOffset),
    login: (body, extra = {}) =>
      app.inject({
        method: 'POST',
        url: '/api/platform/auth/login',
        payload: body,
        headers: {
          ...(extra.origin === null ? {} : { origin: extra.origin ?? PLATFORM_ORIGIN }),
          ...(extra.cookie ? { cookie: extra.cookie } : {}),
        },
        ...(extra.ip ? { remoteAddress: extra.ip } : {}),
      }),
    async session(user) {
      now += 30_000;
      const res = await kit.login({
        email: user.email,
        password: PASSWORD,
        code: kit.code(user),
      });
      expect(res.statusCode).toBe(200);
      return cookieOf(res);
    },
    stepUpRaw: (cookie, code) =>
      app.inject({
        method: 'POST',
        url: '/api/platform/auth/step-up',
        payload: { code },
        headers: { origin: PLATFORM_ORIGIN, cookie },
      }),
    async stepUp(user, cookie) {
      now += 30_000;
      const res = await kit.stepUpRaw(cookie, kit.code(user));
      expect(res.statusCode).toBe(200);
    },
    async close() {
      await app.close();
      await purgeAuditLog(db, [], emails);
      await db.platformUser.deleteMany({ where: { email: { in: emails } } });
      await db.partner.deleteMany({ where: { id: { in: partnerIds } } });
      await db.$disconnect();
    },
  };
  return kit;
}

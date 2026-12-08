// Database rules of part А (ADR 0019): branches, organization caps and addresses, access kinds, the
// owner role, impersonation tickets and journal rows. These hold even for the unscoped client.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { purgeAuditLog } from '../../../../tests/support/purge-platform-audit.js';
import { createPrisma } from '../db.js';
import type { Prisma } from '../generated/prisma/client.js';

const db = createPrisma();
const MAIL = 'suoq-model@platform.test';
const LOGIN = 'suoq-model-user';
const orgs = { a: '', b: '' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

beforeAll(async () => {
  orgs.a = (await db.organization.create({ data: { name: 'suoq-model A' } })).id;
  orgs.b = (await db.organization.create({ data: { name: 'suoq-model B' } })).id;
});
afterAll(async () => {
  const ids = [orgs.a, orgs.b];
  const where = { organizationId: { in: ids } };
  await purgeAuditLog(db, ids);
  await db.impersonationTicket.deleteMany({ where });
  await db.platformUser.deleteMany({ where: { email: MAIL } });
  await db.entitlement.deleteMany({ where });
  await db.session.deleteMany({ where });
  await db.user.deleteMany({ where });
  await db.screen.deleteMany({ where });
  await db.branch.deleteMany({ where });
  await db.organization.deleteMany({ where: { id: { in: ids } } });
  await db.$disconnect();
});

const update = (data: Prisma.OrganizationUpdateInput, id = orgs.a) =>
  db.organization.update({ where: { id }, data });

describe('Organization caps, branding and addresses', () => {
  it('gets its own uuid and no caps, name, colour or slug', async () => {
    const [a, b] = await Promise.all(
      [orgs.a, orgs.b].map((id) => db.organization.findUniqueOrThrow({ where: { id } })),
    );
    expect(a).toMatchObject({
      maxBranches: null,
      maxScreens: null,
      maxUsers: null,
      displayName: null,
      brandColor: null,
      slug: null,
    });
    expect(a!.uuid).toMatch(UUID);
    expect(b!.uuid).toMatch(UUID);
    expect(a!.uuid).not.toBe(b!.uuid);
    await expect(update({ uuid: b!.uuid })).rejects.toThrow(/Unique constraint/);
  });

  it('accepts caps of zero or more only', async () => {
    for (const key of ['maxBranches', 'maxScreens', 'maxUsers'] as const) {
      await expect(update({ [key]: -1 }), key).rejects.toThrow();
      await expect(update({ [key]: 0 })).resolves.toBeTruthy();
      await expect(update({ [key]: null })).resolves.toBeTruthy();
    }
  });

  it('keeps the brand colour a lower-case #rrggbb', async () => {
    for (const brandColor of ['', 'red', '#fff', '#12345G', '#ABCDEF', '#1234567']) {
      await expect(update({ brandColor }), brandColor).rejects.toThrow();
    }
    await expect(update({ brandColor: '#0a7d5c' })).resolves.toBeTruthy();
  });

  it('keeps the slug lower-case latin, unique and never shaped like a uuid', async () => {
    for (const slug of [
      '',
      'ab',
      'Clinic',
      'лікарня',
      'a_b',
      '-abc',
      'abc-',
      'a--b',
      'a b',
      'abc\n',
      'x'.repeat(64),
      '0b0f3a52-6f0e-4d1c-9a57-0d6a3c1e2b4f',
    ]) {
      await expect(update({ slug }), JSON.stringify(slug)).rejects.toThrow();
    }
    await expect(update({ slug: 'clinic-3' })).resolves.toBeTruthy();
    await expect(update({ slug: 'clinic-3' }, orgs.b)).rejects.toThrow(/Unique constraint/);
    await expect(update({ slug: 'x'.repeat(63) })).resolves.toBeTruthy();
  });
});

describe('Branch and Screen.branchId', () => {
  const branch = (organizationId: string, name = 'Філія') =>
    db.branch.create({ data: { organizationId, name } });

  it('assigns a screen only to a branch of its own organization', async () => {
    const own = await branch(orgs.a);
    const foreign = await branch(orgs.b);
    expect(own.address).toBe('');
    const screen = await db.screen.create({ data: { organizationId: orgs.a, name: 's' } });
    expect(screen.branchId).toBeNull();
    const where = { id: screen.id };
    await expect(db.screen.update({ where, data: { branchId: foreign.id } })).rejects.toThrow();
    await expect(
      db.screen.create({ data: { organizationId: orgs.a, name: 'x', branchId: foreign.id } }),
    ).rejects.toThrow();
    await expect(db.screen.update({ where, data: { branchId: own.id } })).resolves.toBeTruthy();
    // A screen cannot be moved to another organization while it sits in a branch, nor a branch
    // with screens.
    await expect(db.screen.update({ where, data: { organizationId: orgs.b } })).rejects.toThrow();
    await expect(
      db.branch.update({ where: { id: own.id }, data: { organizationId: orgs.b } }),
    ).rejects.toThrow();
    await expect(db.branch.delete({ where: { id: own.id } })).rejects.toThrow();
    await db.screen.update({ where, data: { branchId: null } });
    await expect(db.branch.delete({ where: { id: own.id } })).resolves.toBeTruthy();
  });
});

describe('Entitlement kind, branches and operator limit', () => {
  const limits = { screens: 1, branches: 1, users: 1 };
  const create = (over: Partial<Prisma.EntitlementUncheckedCreateInput> = {}) =>
    db.entitlement.create({
      data: {
        organizationId: orgs.a,
        productCode: 'medical',
        limits,
        startsAt: new Date('2026-01-01T00:00:00Z'),
        endsAt: new Date('2027-01-01T00:00:00Z'),
        status: 'closed',
        createdBy: 'test',
        ...over,
      },
    });

  it('defaults to a subscription of all branches', async () => {
    expect(await create()).toMatchObject({ kind: 'subscription', branchIds: [] });
    await expect(create({ branchIds: ['b1', 'b2'] })).resolves.toBeTruthy();
  });

  it('has no end exactly when there is no subscription', async () => {
    await expect(create({ endsAt: null })).rejects.toThrow();
    await expect(create({ kind: 'no_subscription' })).rejects.toThrow();
    await expect(create({ kind: 'no_subscription', endsAt: null })).resolves.toMatchObject({
      endsAt: null,
    });
  });

  it('takes an optional whole number of operators', async () => {
    for (const operators of [-1, 1.5, '2', null]) {
      await expect(
        create({ limits: { ...limits, operators } }),
        String(operators),
      ).rejects.toThrow();
    }
    await expect(create({ limits: { ...limits, operators: 0 } })).resolves.toBeTruthy();
  });
});

describe('the owner role', () => {
  const user = (organizationId: string, n: number, role: 'owner' | 'admin') =>
    db.user.create({
      data: { organizationId, login: `${LOGIN}-${n}`, passwordHash: 'x', role },
    });

  it('allows at most one owner per organization', async () => {
    await user(orgs.a, 1, 'owner');
    const admin = await user(orgs.a, 2, 'admin');
    await expect(user(orgs.a, 3, 'owner')).rejects.toThrow(/Unique constraint/);
    await expect(
      db.user.update({ where: { id: admin.id }, data: { role: 'owner' } }),
    ).rejects.toThrow(/Unique constraint/);
    await expect(user(orgs.b, 4, 'owner')).resolves.toBeTruthy();
  });
});

describe('impersonation', () => {
  const hash = (v: string) => createHash('sha256').update(v).digest('hex');
  const createdAt = new Date('2026-12-08T10:00:00Z');
  const later = (ms: number) => new Date(createdAt.getTime() + ms);
  let platformUserId = '';

  beforeAll(async () => {
    const u = await db.platformUser.create({
      data: { email: MAIL, passwordHash: 'x', role: 'support', totpSecretEnc: 'x' },
    });
    expect(u.canImpersonate).toBe(false);
    platformUserId = u.id;
  });

  const ticket = (over: Partial<Prisma.ImpersonationTicketUncheckedCreateInput> = {}) =>
    db.impersonationTicket.create({
      data: {
        tokenHash: hash('t1'),
        platformUserId,
        organizationId: orgs.a,
        createdAt,
        expiresAt: later(60_000),
        ...over,
      },
    });

  it('stores only a SHA-256 hash, for at most 60 seconds', async () => {
    await expect(ticket({ tokenHash: 'plain-token' })).rejects.toThrow();
    await expect(ticket({ expiresAt: later(60_001) })).rejects.toThrow();
    await expect(ticket({ expiresAt: createdAt })).rejects.toThrow();
    await expect(ticket()).resolves.toMatchObject({ usedAt: null });
    await expect(ticket()).rejects.toThrow(/Unique constraint/);
  });

  it('can be used once by a conditional update', async () => {
    const use = () =>
      db.impersonationTicket.updateMany({
        where: { tokenHash: hash('t1'), usedAt: null, expiresAt: { gt: later(1) } },
        data: { usedAt: later(1) },
      });
    const results = await Promise.all([use(), use()]);
    expect(results.map((r) => r.count).sort()).toEqual([0, 1]);
  });

  it('goes with the platform user', async () => {
    await db.platformUser.delete({ where: { id: platformUserId } });
    expect(await db.impersonationTicket.count({ where: { organizationId: orgs.a } })).toBe(0);
  });

  it('marks a session', async () => {
    const owner = await db.user.findUniqueOrThrow({ where: { login: `${LOGIN}-1` } });
    const session = await db.session.create({
      data: {
        organizationId: orgs.a,
        userId: owner.id,
        tokenHash: 'suoq-model-session',
        expiresAt: later(1),
      },
    });
    expect(session.impersonatedBy).toBeNull();
  });

  it('writes journal rows that nobody can change or remove', async () => {
    const data = {
      organizationId: orgs.a,
      actor: 'Підтримка платформи',
      action: 'update',
      impersonatedBy: 'platform-user-id',
    };
    // The client sees these rows, so they never carry the address of the platform staff.
    await expect(db.auditLog.create({ data: { ...data, ip: '203.0.113.7' } })).rejects.toThrow();
    const row = await db.auditLog.create({ data });
    const where = { id: row.id };
    for (const write of [
      () => db.auditLog.update({ where, data: { actor: 'x' } }),
      () => db.auditLog.update({ where, data: { impersonatedBy: null } }),
      () => db.auditLog.delete({ where }),
      () => db.auditLog.deleteMany({ where: { organizationId: orgs.a } }),
      () => db.$executeRawUnsafe('TRUNCATE "AuditLog"'),
    ]) {
      await expect(write()).rejects.toThrow(/immutable/);
    }
    const plain = await db.auditLog.create({
      data: { organizationId: orgs.a, actor: 'client', action: 'update' },
    });
    await expect(
      db.auditLog.update({ where: { id: plain.id }, data: { impersonatedBy: 'x' } }),
    ).rejects.toThrow(/immutable/);
    await expect(db.auditLog.delete({ where: { id: plain.id } })).resolves.toBeTruthy();
    // The retention cleanup keeps them by this filter.
    await expect(
      db.auditLog.deleteMany({
        where: {
          organizationId: orgs.a,
          actorType: { not: 'platform' },
          impersonatedBy: null,
        },
      }),
    ).resolves.toBeTruthy();
  });
});

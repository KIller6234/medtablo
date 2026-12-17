import argon2 from 'argon2';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrisma, type PrismaClient } from './db.js';
import { DEMO_ORG_ID, seedDatabase } from './seed.js';
import { forOrganization, NOOP_HOOKS } from './tenant.js';

const db = createPrisma();
const PASSWORD = 'test-only-password-1!';

beforeAll(async () => {
  await seedDatabase(db, { adminPassword: PASSWORD });
});
afterAll(async () => {
  await db.$disconnect();
});

describe('seed', () => {
  it('creates 13 doctors on 3 floors, uk+en, settings and an admin', async () => {
    expect(await db.doctor.count({ where: { organizationId: DEMO_ORG_ID } })).toBe(13);
    expect(await db.floor.count({ where: { organizationId: DEMO_ORG_ID } })).toBe(3);
    const langs = await db.language.findMany({ where: { organizationId: DEMO_ORG_ID } });
    expect(langs.map((l) => l.code).sort()).toEqual(['en', 'uk']);
    expect(await db.settings.count({ where: { organizationId: DEMO_ORG_ID } })).toBe(1);
    expect(await db.entitlement.findMany({ where: { organizationId: DEMO_ORG_ID } })).toMatchObject(
      [{ productCode: 'medical', status: 'active' }],
    );
    const doctor = await db.doctor.findFirstOrThrow({
      where: { name: { startsWith: 'Калинічев' } },
    });
    expect(doctor.hours).toEqual([
      '08:00–14:00',
      '14:00–18:00',
      '08:00–14:00',
      '14:00–18:00',
      '08:00–14:00',
    ]);
    expect(doctor.translations).toMatchObject({ en: { name: 'Kalynichev Stanislav Yevhenovych' } });
  });

  it('seeds uk and en as built-in, enabled rows holding no overrides (the catalogue covers them)', async () => {
    for (const code of ['uk', 'en'] as const) {
      const row = await db.language.findFirstOrThrow({
        where: { organizationId: DEMO_ORG_ID, code },
      });
      expect(row).toMatchObject({ builtin: true, enabled: true });
      expect(row.strings).toEqual({});
    }
  });

  it('stores the admin password as an argon2id hash', async () => {
    const admin = await db.user.findFirstOrThrow({ where: { login: 'admin' } });
    expect(admin.role).toBe('admin');
    expect(admin.passwordHash.startsWith('$argon2id$')).toBe(true);
    expect(admin.passwordHash).not.toContain(PASSWORD);
    expect(await argon2.verify(admin.passwordHash, PASSWORD)).toBe(true);
  });

  it('is idempotent and does not need a password on re-run', async () => {
    await seedDatabase(db);
    await seedDatabase(db);
    // Only the seeded organization: a parallel test file may create others in the shared database.
    const where = { organizationId: DEMO_ORG_ID };
    expect(await db.doctor.count({ where })).toBe(13);
    expect(await db.floor.count({ where })).toBe(3);
    expect(await db.language.count({ where })).toBe(2);
    expect(await db.user.count({ where })).toBe(1);
    expect(await db.organization.count({ where: { id: DEMO_ORG_ID } })).toBe(1);
    expect(await db.entitlement.count({ where })).toBe(1);
  });
});

describe('constraints', () => {
  it('guards languages: code format, uk always enabled, only uk/en built in', async () => {
    const make = (data: { code: string; enabled?: boolean; builtin?: boolean }) =>
      db.language.create({ data: { organizationId: DEMO_ORG_ID, name: 'x', ...data } });
    await expect(make({ code: 'DE' })).rejects.toThrow();
    await expect(make({ code: 'german' })).rejects.toThrow();
    await expect(make({ code: 'de', builtin: true })).rejects.toThrow();
    await expect(
      db.language.update({
        where: { organizationId_code: { organizationId: DEMO_ORG_ID, code: 'uk' } },
        data: { enabled: false },
      }),
    ).rejects.toThrow();
    const de = await make({ code: 'de', enabled: false });
    await make({ code: 'pt-BR' });
    await db.language.deleteMany({ where: { id: { in: [de.id] } } });
    await db.language.deleteMany({ where: { organizationId: DEMO_ORG_ID, code: 'pt-BR' } });
  });

  it('keeps screen pairing codes globally unique', async () => {
    const other = await db.organization.create({ data: { name: 'Other clinic' } });
    await db.screen.create({
      data: { organizationId: DEMO_ORG_ID, name: 'S1', pairCode: '123456' },
    });
    await expect(
      db.screen.create({ data: { organizationId: other.id, name: 'S2', pairCode: '123456' } }),
    ).rejects.toThrow();
    // Paired screens have no code; many NULLs are allowed.
    await db.screen.create({ data: { organizationId: DEMO_ORG_ID, name: 'S3' } });
    await db.screen.create({ data: { organizationId: DEMO_ORG_ID, name: 'S4' } });
  });

  it('keeps language codes unique per organization, not globally', async () => {
    await expect(
      db.language.create({ data: { organizationId: DEMO_ORG_ID, code: 'uk', name: 'dup' } }),
    ).rejects.toThrow();
    const other = await db.organization.create({ data: { name: 'Lang clinic' } });
    await expect(
      db.language.create({ data: { organizationId: other.id, code: 'uk', name: 'Українська' } }),
    ).resolves.toBeTruthy();
  });

  it('refuses to delete a floor that still has doctors or screens', async () => {
    const org = await db.organization.create({ data: { name: 'Floor clinic' } });
    const floor = await db.floor.create({ data: { organizationId: org.id, number: 1 } });
    const doc = await db.doctor.create({
      data: {
        organizationId: org.id,
        floorId: floor.id,
        spec: 's',
        name: 'n',
        hours: ['', '', '', '', ''],
      },
    });
    await expect(db.floor.delete({ where: { id: floor.id } })).rejects.toThrow();
    expect((await db.doctor.findUniqueOrThrow({ where: { id: doc.id } })).floorId).toBe(floor.id);
    await db.doctor.delete({ where: { id: doc.id } });
    await db.floor.delete({ where: { id: floor.id } });
  });
});

describe('tenant isolation', () => {
  it('does not show one organization data to another', async () => {
    const other = await db.organization.create({ data: { name: 'Isolated clinic' } });
    const demo = forOrganization(db, DEMO_ORG_ID, NOOP_HOOKS);
    const isolated = forOrganization(db, other.id, NOOP_HOOKS);

    await isolated.doctor.create({
      data: { spec: 'x', name: 'Only Other', hours: ['', '', '', '', ''] } as never,
    });
    await isolated.auditLog.create({ data: { actor: 'x', action: 'test' } as never });

    expect(await demo.doctor.count()).toBe(13);
    expect(await isolated.doctor.count()).toBe(1);
    expect(await demo.doctor.findMany({ where: { name: 'Only Other' } })).toHaveLength(0);
    expect(await demo.auditLog.count()).toBe(0);
    expect(await isolated.floor.findMany()).toHaveLength(0);
    expect(await isolated.user.findMany()).toHaveLength(0);

    // Cross-tenant access by id must not match.
    const foreign = await db.doctor.findFirstOrThrow({ where: { organizationId: DEMO_ORG_ID } });
    expect(await isolated.doctor.findUnique({ where: { id: foreign.id } })).toBeNull();
    expect(
      (await isolated.doctor.updateMany({ where: { id: foreign.id }, data: { note: 'hacked' } }))
        .count,
    ).toBe(0);
    expect((await isolated.doctor.deleteMany({ where: { id: foreign.id } })).count).toBe(0);
    expect((await db.doctor.findUniqueOrThrow({ where: { id: foreign.id } })).note).toBe('');
  });

  it('forces organizationId on create even if the caller passes another one', async () => {
    const scoped = forOrganization(db, DEMO_ORG_ID, NOOP_HOOKS);
    const other = await db.organization.create({ data: { name: 'Spoof clinic' } });
    const row = await scoped.auditLog.create({
      data: { actor: 'a', action: 'b', organizationId: other.id } as never,
    });
    expect(row.organizationId).toBe(DEMO_ORG_ID);
  });
});

describe('tenant-root protections', () => {
  it('rejects update data that moves a row to another organization', async () => {
    const other = await db.organization.create({ data: { name: 'Mover target' } });
    const scoped = forOrganization(db, DEMO_ORG_ID, NOOP_HOOKS);
    const doc = await db.doctor.findFirstOrThrow({ where: { organizationId: DEMO_ORG_ID } });
    await expect(
      scoped.doctor.update({ where: { id: doc.id }, data: { organizationId: other.id } as never }),
    ).rejects.toThrow(/not allowed/);
    await expect(
      scoped.doctor.updateMany({ data: { organization: { connect: { id: other.id } } } as never }),
    ).rejects.toThrow(/not allowed/);
    await expect(
      scoped.settings.upsert({
        where: { organizationId: DEMO_ORG_ID },
        update: { organizationId: other.id } as never,
        create: {} as never,
      }),
    ).rejects.toThrow(/not allowed/);
    expect((await db.doctor.findUniqueOrThrow({ where: { id: doc.id } })).organizationId).toBe(
      DEMO_ORG_ID,
    );
  });

  it('scopes Organization to the current one and forbids create/delete/upsert', async () => {
    const other = await db.organization.create({ data: { name: 'Hidden clinic' } });
    const scoped = forOrganization(db, DEMO_ORG_ID, NOOP_HOOKS);
    const all = await scoped.organization.findMany();
    expect(all.map((o) => o.id)).toEqual([DEMO_ORG_ID]);
    expect(await scoped.organization.findUnique({ where: { id: other.id } })).toBeNull();
    expect(await scoped.organization.count()).toBe(1);
    expect(
      (await scoped.organization.updateMany({ where: { id: other.id }, data: { name: 'x' } }))
        .count,
    ).toBe(0);
    await expect(scoped.organization.delete({ where: { id: DEMO_ORG_ID } })).rejects.toThrow(
      /not allowed/,
    );
    await expect(scoped.organization.deleteMany()).rejects.toThrow(/not allowed/);
    await expect(scoped.organization.create({ data: { name: 'new' } })).rejects.toThrow(
      /not allowed/,
    );
    await expect(
      scoped.organization.update({ where: { id: DEMO_ORG_ID }, data: { id: other.id } }),
    ).rejects.toThrow(/not allowed/);
    expect((await db.organization.findUniqueOrThrow({ where: { id: other.id } })).name).toBe(
      'Hidden clinic',
    );
  });
});

describe('seed password rules', () => {
  it('rejects a short admin password', async () => {
    const fresh = createPrisma(process.env.DATABASE_URL);
    try {
      await fresh
        .$transaction(async (tx) => {
          await tx.user.deleteMany();
          await expect(
            seedDatabase(tx as unknown as PrismaClient, { adminPassword: 'short' }),
          ).rejects.toThrow('at least 10');
          throw new Error('rollback');
        })
        .catch((e: Error) => expect(e.message).toBe('rollback'));
    } finally {
      await fresh.$disconnect();
    }
  });
});

describe('check constraints', () => {
  it('rejects region outside 0..26', async () => {
    await expect(
      db.organization.create({ data: { name: 'Bad region', region: 27 } }),
    ).rejects.toThrow();
    await expect(
      db.organization.create({ data: { name: 'Good region', region: 26 } }),
    ).resolves.toBeTruthy();
  });

  it('rejects a pairCode that is not 6 digits', async () => {
    for (const pairCode of ['12ab', '12345', '1234567']) {
      await expect(
        db.screen.create({ data: { organizationId: DEMO_ORG_ID, name: 'bad', pairCode } }),
      ).rejects.toThrow();
    }
  });
});

describe('tenant extension branches', () => {
  it('scopes upsert and createMany', async () => {
    const org = await db.organization.create({ data: { name: 'Branch clinic' } });
    const scoped = forOrganization(db, org.id, NOOP_HOOKS);
    const row = await scoped.settings.upsert({
      where: { organizationId: org.id },
      update: {},
      create: { langRotation: {}, alerts: {}, queue: {} } as never,
    });
    expect(row.organizationId).toBe(org.id);
    await scoped.floor.createMany({ data: [{ number: 1 }, { number: 2 }] as never });
    expect(await scoped.floor.count()).toBe(2);
    expect(await forOrganization(db, DEMO_ORG_ID, NOOP_HOOKS).floor.count()).toBe(3);
  });

  it('rejects operations outside the allow-list', async () => {
    const scoped = forOrganization(db, DEMO_ORG_ID, NOOP_HOOKS);
    await expect(
      scoped.doctor.createManyAndReturn({ data: [{ spec: 's', name: 'n', hours: [] }] as never }),
    ).rejects.toThrow(/not allowed/);
  });

  it('requires an organizationId', () => {
    expect(() => forOrganization(db, '', NOOP_HOOKS)).toThrow();
  });

  it('seed without a password on an empty database throws', async () => {
    const fresh = createPrisma(process.env.DATABASE_URL);
    try {
      await fresh
        .$transaction(async (tx) => {
          await tx.user.deleteMany();
          await expect(seedDatabase(tx as unknown as PrismaClient)).rejects.toThrow(
            'SEED_ADMIN_PASSWORD is required',
          );
          throw new Error('rollback');
        })
        .catch((e: Error) => expect(e.message).toBe('rollback'));
    } finally {
      await fresh.$disconnect();
    }
  });
});

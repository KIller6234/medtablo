// Relations must not carry a tenant client past its rules (audit 2026-12-08, M1-M3 and L4).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrisma } from './db.js';
import { assertNoRelationWrite, assertReadableRelations, RELATIONS } from './tenant-relations.js';
import { forOrganization, NOOP_HOOKS } from './tenant.js';

const db = createPrisma();
const ids = { a: '', b: '', floorA: '', floorB: '', doctorA: '', entA: '' };
const hours = ['', '', '', '', ''];
const limits = { screens: 1, branches: 1, users: 1 };
const a = () => forOrganization(db, ids.a, NOOP_HOOKS);

beforeAll(async () => {
  for (const key of ['a', 'b'] as const) {
    const organizationId = (await db.organization.create({ data: { name: `relations ${key}` } }))
      .id;
    ids[key] = organizationId;
    const floor = await db.floor.create({ data: { organizationId, number: 1 } });
    ids[key === 'a' ? 'floorA' : 'floorB'] = floor.id;
    await db.user.create({
      data: { organizationId, login: `relations-${key}`, passwordHash: `HASH-${key}` },
    });
    const doctor = await db.doctor.create({
      data: { organizationId, floorId: floor.id, spec: 's', name: key, hours },
    });
    const entitlement = await db.entitlement.create({
      data: {
        organizationId,
        productCode: 'medical',
        limits,
        startsAt: new Date('2026-01-01T00:00:00Z'),
        endsAt: new Date('2027-01-01T00:00:00Z'),
        status: 'active',
        createdBy: 'staff',
        note: `note-${key}`,
      },
    });
    if (key === 'a') Object.assign(ids, { doctorA: doctor.id, entA: entitlement.id });
  }
});

afterAll(async () => {
  const where = { organizationId: { in: [ids.a, ids.b] } };
  await db.auditLog.deleteMany({ where });
  await db.entitlement.deleteMany({ where });
  await db.user.deleteMany({ where });
  await db.doctor.deleteMany({ where });
  await db.floor.deleteMany({ where });
  await db.organization.deleteMany({ where: { id: { in: [ids.a, ids.b] } } });
  await db.$disconnect();
});

describe('relation map', () => {
  it('lists exactly the relation fields of schema.prisma', () => {
    const schema = readFileSync(join(import.meta.dirname, '../prisma/schema.prisma'), 'utf8');
    const models = [...schema.matchAll(/^model (\w+) \{\n([\s\S]*?)^\}/gm)];
    const names = new Set(models.map((m) => m[1]!));
    const fromSchema = Object.fromEntries(
      models.map(([, model, body]) => [
        model,
        Object.fromEntries(
          [...body!.matchAll(/^ {2}(\w+)\s+(\w+)(?:\[\]|\?)?(?=\s|$)/gm)]
            .filter(([, , type]) => names.has(type!))
            .map(([, field, type]) => [field, type]),
        ),
      ]),
    );
    expect(RELATIONS).toEqual(fromSchema);
  });
});

describe('reading through a shared platform row', () => {
  const others = {
    entitlements: {
      select: {
        note: true,
        organization: { select: { users: { select: { passwordHash: true } } } },
      },
    },
  };
  const oracle = {
    entitlements: {
      some: { organization: { users: { some: { passwordHash: { startsWith: 'HASH-b' } } } } },
    },
  };

  it('is refused in select, include, _count, where, orderBy, having and the fluent API', async () => {
    const s = a().entitlement;
    for (const [name, call] of Object.entries({
      select: () => s.findFirst({ select: { product: { select: others } } }),
      include: () => s.findMany({ include: { plan: { include: { entitlements: true } } } }),
      count: () => s.findMany({ include: { product: { include: { _count: true } } } }),
      countSelect: () =>
        s.findMany({
          select: { plan: { select: { _count: { select: { entitlements: true } } } } },
        }),
      where: () => s.count({ where: { product: oracle } }),
      whereIs: () => s.count({ where: { product: { is: oracle } } }),
      whereNested: () => s.findMany({ where: { OR: [{ NOT: { plan: { is: oracle } } }] } }),
      orderBy: () => s.findMany({ orderBy: { product: { entitlements: { _count: 'asc' } } } }),
      having: () =>
        s.groupBy({ by: ['productCode'], having: { product: oracle } as never, orderBy: {} }),
      fluent: () => s.findFirst().product().entitlements(),
      fromOwnOrg: () =>
        a().organization.findFirst({
          select: { entitlements: { select: { product: { select: others } } } },
        }),
      fromUser: () =>
        a().user.findFirst({
          include: { organization: { include: { entitlements: { where: { plan: oracle } } } } },
        }),
    })) {
      await expect(call(), name).rejects.toThrow(/not allowed/);
    }
  });

  it('refuses _count: true on Organization, which counts journal rows too', async () => {
    await expect(a().organization.findFirst({ include: { _count: true } })).rejects.toThrow(
      /journal/,
    );
    await expect(
      a().user.findFirst({ include: { organization: { include: { _count: true } } } }),
    ).rejects.toThrow(/journal/);
  });

  it('keeps the own product and plan readable, and the queries the app uses', async () => {
    expect(
      await a().entitlement.findFirst({
        where: { product: { status: 'on_sale' } },
        orderBy: { product: { name: 'asc' } },
        select: { id: true, product: { select: { name: true } }, plan: true },
      }),
    ).toMatchObject({ id: ids.entA, product: { name: 'МедТабло' }, plan: null });
    expect(
      await a().floor.findFirst({ include: { _count: { select: { doctors: true } } } }),
    ).toMatchObject({ _count: { doctors: 1 } });
    expect(
      await a().doctor.findMany({
        orderBy: [{ floor: { number: 'asc' } }],
        select: { floor: { select: { number: true } } },
      }),
    ).toEqual([{ floor: { number: 1 } }]);
    expect(await a().floor.findFirst({ include: { _count: true } })).toMatchObject({
      _count: { doctors: 1, screens: 0 },
    });
    // A JSON filter value is data, whatever its keys are called.
    expect(
      await a().doctor.findMany({ where: { translations: { equals: { entitlements: 1 } } } }),
    ).toEqual([]);
    expect(() =>
      assertReadableRelations('Product', { select: { name: true, _count: false } }),
    ).not.toThrow();
  });
});

describe('nested writes', () => {
  const viaDoctor = (organization: object) =>
    a().floor.update({
      where: { id: ids.floorA },
      data: {
        doctors: {
          update: { where: { id: ids.doctorA }, data: { organization: { update: organization } } },
        },
      },
    });

  it('are refused at any depth: journal, entitlement, catalogue, other organizations', async () => {
    for (const [name, call] of Object.entries({
      forge: () =>
        viaDoctor({
          auditLogs: { create: { actorType: 'platform', actor: 'forged', action: 'x' } },
        }),
      wipeJournal: () => viaDoctor({ auditLogs: { deleteMany: {} } }),
      limits: () => viaDoctor({ entitlements: { updateMany: { where: {}, data: { note: 'x' } } } }),
      catalogue: () =>
        viaDoctor({
          entitlements: {
            update: { where: { id: ids.entA }, data: { product: { update: { name: 'x' } } } },
          },
        }),
      steal: () =>
        a().organization.update({
          where: { id: ids.a },
          data: { floors: { connect: { id: ids.floorB } } },
        }),
      createInB: () =>
        a().floor.create({
          data: {
            number: 9,
            doctors: {
              create: { spec: 's', name: 'x', hours, organization: { connect: { id: ids.b } } },
            },
          } as never,
        }),
      createMany: () =>
        a().floor.createMany({ data: [{ number: 8, doctors: { create: [] } }] as never }),
      upsertCreate: () =>
        a().floor.upsert({
          where: { id: 'none' },
          create: { number: 7, screens: { connect: [] } } as never,
          update: {},
        }),
      upsertUpdate: () =>
        a().floor.upsert({
          where: { id: ids.floorA },
          create: { number: 1 } as never,
          update: { screens: { deleteMany: {} } },
        }),
      connectFloor: () =>
        a().doctor.update({
          where: { id: ids.doctorA },
          data: { floor: { connect: { id: ids.floorB } } },
        }),
    })) {
      await expect(call(), name).rejects.toThrow(/not allowed/);
    }
    expect(await db.floor.findUniqueOrThrow({ where: { id: ids.floorB } })).toMatchObject({
      organizationId: ids.b,
    });
    expect(await db.floor.count({ where: { organizationId: ids.a } })).toBe(1);
    expect(await db.doctor.count({ where: { organizationId: ids.b } })).toBe(1);
    expect(await db.auditLog.count({ where: { organizationId: ids.a } })).toBe(0);
    expect((await db.entitlement.findUniqueOrThrow({ where: { id: ids.entA } })).note).toBe(
      'note-a',
    );
  });

  it('leave columns alone, JSON and foreign keys included', async () => {
    await expect(
      a().doctor.update({
        where: { id: ids.doctorA },
        data: { floorId: ids.floorA, translations: { floor: { connect: 1 } } },
      }),
    ).resolves.toBeTruthy();
    expect(() => assertNoRelationWrite('Doctor', { floor: undefined })).not.toThrow();
  });
});

// R2.4: the migration of a clinic that existed before the platform (production v0.5 shape: floors,
// doctors, screens, users, settings; no branch, no access) into the platform model.
import { createHash } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createPrisma } from './db.js';
import { createEntitlements } from './platform/entitlements/index.js';
import { buildPlayerStateBody } from './screens/player-state.js';
import {
  ACTION,
  fingerprint,
  migrateExistingOrgs,
  MigrationRefusal,
  parseArgs,
  runCli,
  type CliArgs,
  type Io,
} from './migrate-existing-org-core.js';

const db = createPrisma();
const P = 'mig24';
const NOW = new Date('2026-12-15T10:00:00Z');
const hours = ['08:00–14:00', '', '', '', ''];

const wipe = async () => {
  const orgs = await db.organization.findMany({
    where: { name: { startsWith: 'Mig24 ' } },
    select: { id: true },
  });
  const ids = orgs.map((o) => o.id);
  const where = { organizationId: { in: ids } };
  await db.auditLog.deleteMany({ where });
  await db.entitlement.deleteMany({ where });
  await db.screen.deleteMany({ where });
  await db.doctor.deleteMany({ where });
  await db.floor.deleteMany({ where });
  await db.branch.deleteMany({ where });
  await db.user.deleteMany({ where });
  await db.settings.deleteMany({ where });
  await db.language.deleteMany({ where });
  await db.organization.deleteMany({ where: { id: { in: ids } } });
};
beforeEach(wipe);
afterAll(async () => {
  await wipe();
  await db.$disconnect();
});

/** A clinic as production v0.5 has it: no branch, no access, branchId NULL everywhere. */
async function v05Clinic(tag: string, name = `Mig24 ${tag}`) {
  const org = await db.organization.create({ data: { name, slug: `${P}-${tag}` } });
  const organizationId = org.id;
  await db.settings.create({
    data: {
      organizationId,
      langRotation: { langs: ['uk', 'en'], seconds: 15 },
      alerts: { oblast: 3 },
      queue: {},
    },
  });
  await db.language.createMany({
    data: [
      { organizationId, code: 'uk', name: 'Українська', builtin: true },
      { organizationId, code: 'en', name: 'English', builtin: true },
    ],
  });
  const floors = [];
  for (const number of [1, 2, 3]) {
    floors.push(
      await db.floor.create({
        data: { organizationId, number, name: `Поверх ${number}`, shelter: `Укриття ${number}` },
      }),
    );
  }
  for (let i = 0; i < 6; i++) {
    await db.doctor.create({
      data: {
        organizationId,
        floorId: i === 5 ? null : floors[i % 3]!.id,
        spec: 'Терапевт',
        name: `Лікар ${tag} ${i}`,
        cabinet: String(10 + i),
        hours,
      },
    });
  }
  await db.screen.create({
    data: { organizationId, name: 'Екран 1', floorId: floors[0]!.id, tokenHash: `${P}${tag}t1` },
  });
  await db.screen.create({
    data: { organizationId, name: 'Усі поверхи', floorId: null, tokenHash: `${P}${tag}t2` },
  });
  for (const role of ['admin', 'editor'] as const) {
    await db.user.create({
      data: { organizationId, login: `${P}-${tag}-${role}`, passwordHash: 'x', role },
    });
  }
  return { id: organizationId, floors };
}

const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
/** What every board of the clinic gets (the all-floors screen and one per floor). */
async function boards(organizationId: string, floorIds: string[]) {
  const out: string[] = [];
  for (const floorId of [null, ...floorIds]) {
    out.push(sha(await buildPlayerStateBody(db, { organizationId, floorId })));
  }
  return out;
}
const rows = async (organizationId: string) => ({
  floors: await db.floor.findMany({ where: { organizationId }, orderBy: { id: 'asc' } }),
  doctors: await db.doctor.findMany({ where: { organizationId }, orderBy: { id: 'asc' } }),
  screens: await db.screen.findMany({ where: { organizationId }, orderBy: { id: 'asc' } }),
  users: await db.user.findMany({ where: { organizationId }, orderBy: { id: 'asc' } }),
  settings: await db.settings.findMany({ where: { organizationId } }),
});
const withoutBranch = <T extends { branchId: string | null }>(list: T[]) =>
  list.map((row) => ({ ...row, branchId: null }));

const args = (over: Partial<CliArgs> = {}, ref = 'x'): CliArgs => ({
  target: { kind: 'org', ref },
  dryRun: false,
  confirm: false,
  limits: {},
  options: ['queue', 'widget', 'api', 'branding'],
  ...over,
});
const io = () => {
  const lines: { out: string[]; err: string[] } = { out: [], err: [] };
  const sink: Io = { out: (l) => lines.out.push(l), err: (l) => lines.err.push(l) };
  return { lines, sink };
};
const counts = async (organizationId: string) => ({
  branches: await db.branch.count({ where: { organizationId } }),
  entitlements: await db.entitlement.count({ where: { organizationId } }),
  audit: await db.auditLog.count({ where: { organizationId, action: ACTION } }),
});

describe('parseArgs', () => {
  it('needs exactly one of --org and --all', () => {
    expect(() => parseArgs([])).toThrow();
    expect(() => parseArgs(['--org', 'a', '--all'])).toThrow();
    expect(parseArgs(['--all']).target).toEqual({ kind: 'all' });
    expect(parseArgs(['--org=abc', '--dry-run']).dryRun).toBe(true);
  });

  it('reads limits and options, refuses bad values and repeats', () => {
    const a = parseArgs(['--org', 'a', '--max-screens', '7', '--options', 'queue,api']);
    expect(a.limits).toEqual({ screens: 7 });
    expect(a.options).toEqual(['queue', 'api']);
    expect(parseArgs(['--org', 'a', '--options', 'none']).options).toEqual([]);
    for (const bad of [
      ['--org', 'a', '--max-users', '-1'],
      ['--org', 'a', '--max-users', 'x'],
      ['--org', 'a', '--options', 'queue,evil'],
      ['--org', 'a', '--org', 'b'],
      ['--org', 'a', '--confirm=yes'],
      ['--org', 'a', 'positional'],
      ['--org'],
      ['--org', ' '],
    ]) {
      expect(() => parseArgs(bad), bad.join(' ')).toThrow();
    }
  });
});

describe('migration of a v0.5 clinic', () => {
  it('creates the first branch, backfills it, grants an active medical access and journals it', async () => {
    const c = await v05Clinic('a');
    const before = await rows(c.id);
    const boardsBefore = await boards(
      c.id,
      c.floors.map((f) => f.id),
    );

    const { results } = await migrateExistingOrgs(db, args({}, c.id), { now: NOW });
    const r = results[0]!;
    expect(r.action).toBe('migrate');

    const branches = await db.branch.findMany({ where: { organizationId: c.id } });
    expect(branches).toHaveLength(1);
    expect(branches[0]!.name).toBe('Mig24 a');
    const after = await rows(c.id);
    expect(after.floors.every((f) => f.branchId === branches[0]!.id)).toBe(true);
    expect(after.doctors.every((d) => d.branchId === branches[0]!.id)).toBe(true);
    expect(after.screens.every((s) => s.branchId === null)).toBe(true);

    // Nothing else of the clinic moved: every column but branchId is identical, updatedAt too.
    expect(withoutBranch(after.floors)).toEqual(withoutBranch(before.floors));
    expect(withoutBranch(after.doctors)).toEqual(withoutBranch(before.doctors));
    expect(after.screens).toEqual(before.screens);
    expect(after.users).toEqual(before.users);
    expect(after.settings).toEqual(before.settings);
    expect(
      await boards(
        c.id,
        c.floors.map((f) => f.id),
      ),
    ).toEqual(boardsBefore);
    expect(r.after!.hashes).toEqual(r.before.hashes);
    expect(r.after!.counts).toEqual({ ...r.before.counts, Branch: 1 });

    const e = await db.entitlement.findMany({ where: { organizationId: c.id } });
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({
      productCode: 'medical',
      status: 'active',
      kind: 'no_subscription',
      endsAt: null,
      planId: null,
      branchIds: [],
      limits: { screens: 50, branches: 5, users: 50 },
      options: ['queue', 'widget', 'api', 'branding'],
      createdBy: 'system',
    });
    expect(e[0]!.startsAt).toEqual(NOW);

    const log = await db.auditLog.findMany({ where: { organizationId: c.id, action: ACTION } });
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ actorType: 'system', entity: 'organization', entityId: c.id });
    const text = JSON.stringify(log[0]);
    expect(text).not.toMatch(/passwordHash|tokenHash|secret|token/i);
    expect(log[0]!.after).toMatchObject({
      backfilledFloors: 3,
      backfilledDoctors: 6,
      branchCreated: true,
    });
  });

  it('active access means the cabinet and alerts work as before', async () => {
    const c = await v05Clinic('ok');
    await migrateExistingOrgs(db, args({}, c.id), { now: NOW });
    const ent = createEntitlements({ db, clock: () => NOW.getTime() + 1000 });
    expect(await ent.state(c.id, 'medical')).toMatchObject({ status: 'active', endsAt: null });
    expect(await ent.check(c.id, 'medical', 'write')).toEqual({ ok: true });
    expect(await ent.check(c.id, 'medical', 'option:queue')).toEqual({ ok: true });
    expect(await ent.options(c.id, 'medical')).toEqual(['queue', 'widget', 'api', 'branding']);
    // Limits are above the usage: nothing existing is cut off and new rows are still possible.
    for (const kind of ['screens', 'branches', 'users'] as const) {
      expect(await ent.check(c.id, 'medical', `limit:${kind}`)).toEqual({ ok: true });
    }
  });

  it('keeps an existing branch, uses the oldest, and fills only the rows without a branch', async () => {
    const c = await v05Clinic('b');
    const old = await db.branch.create({
      data: { organizationId: c.id, name: 'Стара', createdAt: new Date('2026-01-01') },
    });
    await db.branch.create({
      data: { organizationId: c.id, name: 'Нова', createdAt: new Date('2026-06-01') },
    });
    const keep = await db.branch.findFirstOrThrow({
      where: { organizationId: c.id, name: 'Нова' },
    });
    await db.floor.update({ where: { id: c.floors[1]!.id }, data: { branchId: keep.id } });
    const doc = await db.doctor.findFirstOrThrow({
      where: { organizationId: c.id, floorId: c.floors[1]!.id },
    });
    await db.doctor.update({ where: { id: doc.id }, data: { branchId: keep.id } });

    const { results } = await migrateExistingOrgs(db, args({}, c.id), { now: NOW });
    expect(results[0]!.branch.create).toBe(false);
    expect(await db.branch.count({ where: { organizationId: c.id } })).toBe(2);
    expect((await db.floor.findUniqueOrThrow({ where: { id: c.floors[1]!.id } })).branchId).toBe(
      keep.id,
    );
    expect((await db.floor.findUniqueOrThrow({ where: { id: c.floors[0]!.id } })).branchId).toBe(
      old.id,
    );
    expect((await db.doctor.findUniqueOrThrow({ where: { id: doc.id } })).branchId).toBe(keep.id);
    // A doctor follows the branch of the floor, a doctor without a floor goes to the oldest branch.
    const noFloor = await db.doctor.findFirstOrThrow({
      where: { organizationId: c.id, floorId: null },
    });
    expect(noFloor.branchId).toBe(old.id);
  });

  it('finds the clinic by slug and by public uuid', async () => {
    const c = await v05Clinic('s');
    const org = await db.organization.findUniqueOrThrow({ where: { id: c.id } });
    const dry = await migrateExistingOrgs(db, args({ dryRun: true }, `${P}-s`));
    expect(dry.results[0]!.organizationId).toBe(c.id);
    const byUuid = await migrateExistingOrgs(db, args({ dryRun: true }, org.uuid));
    expect(byUuid.results[0]!.organizationId).toBe(c.id);
  });

  it('takes limits and options from the arguments, and refuses a limit below the usage', async () => {
    const c = await v05Clinic('l');
    await expect(
      migrateExistingOrgs(db, args({ limits: { screens: 1 } }, c.id), { now: NOW }),
    ).rejects.toBeInstanceOf(MigrationRefusal);
    expect(await counts(c.id)).toEqual({ branches: 0, entitlements: 0, audit: 0 });

    await migrateExistingOrgs(
      db,
      args({ limits: { screens: 9, users: 4 }, options: ['queue'] }, c.id),
      { now: NOW },
    );
    const e = await db.entitlement.findFirstOrThrow({ where: { organizationId: c.id } });
    expect(e.limits).toEqual({ screens: 9, branches: 5, users: 4 });
    expect(e.options).toEqual(['queue']);
  });

  it('raises the default limits to the real usage', async () => {
    const c = await v05Clinic('big');
    for (let i = 0; i < 52; i++) {
      await db.screen.create({
        data: { organizationId: c.id, name: `S${i}`, tokenHash: `${P}big${i}` },
      });
    }
    await migrateExistingOrgs(db, args({}, c.id), { now: NOW });
    const e = await db.entitlement.findFirstOrThrow({ where: { organizationId: c.id } });
    expect((e.limits as { screens: number }).screens).toBe(54);
  });

  it('truncates a very long clinic name for the branch (the name field allows 120)', async () => {
    const c = await v05Clinic('long', `Mig24 ${'я'.repeat(110)}`);
    await migrateExistingOrgs(db, args({}, c.id), { now: NOW });
    const b = await db.branch.findFirstOrThrow({ where: { organizationId: c.id } });
    expect(b.name.length).toBeLessThanOrEqual(120);
  });

  it('works for an empty clinic (no floors, doctors or screens)', async () => {
    const org = await db.organization.create({ data: { name: 'Mig24 empty' } });
    const { results } = await migrateExistingOrgs(db, args({}, org.id), { now: NOW });
    expect(results[0]!.action).toBe('migrate');
    expect(await db.branch.count({ where: { organizationId: org.id } })).toBe(1);
    expect(await db.entitlement.count({ where: { organizationId: org.id } })).toBe(1);
  });
});

describe('idempotency, dry run, skipping', () => {
  it('a second run changes nothing and says so', async () => {
    const c = await v05Clinic('i');
    const first = io();
    expect(await runCli(['--org', c.id, '--confirm'], {}, db, first.sink, { now: NOW })).toBe(0);
    const state = await counts(c.id);
    const snapshot = await rows(c.id);
    const second = io();
    expect(await runCli(['--org', c.id, '--confirm'], {}, db, second.sink)).toBe(0);
    expect(await counts(c.id)).toEqual(state);
    expect(await counts(c.id)).toEqual({ branches: 1, entitlements: 1, audit: 1 });
    expect(await rows(c.id)).toEqual(snapshot);
    expect(second.lines.out.join('\n')).toMatch(/пропущено, доступ medical уже є/);
    expect(second.lines.out.join('\n')).toMatch(/Нічого не змінено/);
  });

  it('--dry-run writes nothing and prints the plan', async () => {
    const c = await v05Clinic('d');
    const before = await rows(c.id);
    const run = io();
    expect(await runCli(['--org', c.id, '--dry-run'], {}, db, run.sink)).toBe(0);
    expect(await counts(c.id)).toEqual({ branches: 0, entitlements: 0, audit: 0 });
    expect(await rows(c.id)).toEqual(before);
    const text = run.lines.out.join('\n');
    expect(text).toContain(c.id);
    expect(text).toContain('буде зроблено');
    expect(text).toContain('3 поверхів і 6 лікарів');
    expect(text).toContain('50/5/50');
  });

  it('skips a clinic that already has an access (any status), touching nothing of it', async () => {
    const c = await v05Clinic('has');
    await db.entitlement.create({
      data: {
        organizationId: c.id,
        productCode: 'medical',
        limits: { screens: 1, branches: 1, users: 1 },
        kind: 'no_subscription',
        status: 'closed',
        startsAt: NOW,
        createdBy: 'seed',
      },
    });
    const before = await rows(c.id);
    const { results } = await migrateExistingOrgs(db, args({}, c.id), { now: NOW });
    expect(results[0]!.action).toBe('skip');
    expect(await counts(c.id)).toEqual({ branches: 0, entitlements: 1, audit: 0 });
    expect(await rows(c.id)).toEqual(before);
  });

  it('--all migrates several clinics, skips the ones with access and the deleted ones', async () => {
    const a = await v05Clinic('m1');
    const b = await v05Clinic('m2');
    const withAccess = await v05Clinic('m3');
    const gone = await v05Clinic('m4');
    await db.entitlement.create({
      data: {
        organizationId: withAccess.id,
        productCode: 'medical',
        limits: { screens: 5, branches: 1, users: 5 },
        kind: 'no_subscription',
        status: 'active',
        startsAt: NOW,
        createdBy: 'seed',
      },
    });
    await db.organization.update({ where: { id: gone.id }, data: { deletedAt: NOW } });
    const { results } = await migrateExistingOrgs(db, args({ target: { kind: 'all' } }), {
      now: NOW,
    });
    const byId = new Map(results.map((r) => [r.organizationId, r.action]));
    expect(byId.get(a.id)).toBe('migrate');
    expect(byId.get(b.id)).toBe('migrate');
    expect(byId.get(withAccess.id)).toBe('skip');
    expect(byId.has(gone.id)).toBe(false);
    expect(await counts(a.id)).toEqual({ branches: 1, entitlements: 1, audit: 1 });
    expect(await counts(b.id)).toEqual({ branches: 1, entitlements: 1, audit: 1 });
    expect(await counts(withAccess.id)).toEqual({ branches: 0, entitlements: 1, audit: 0 });
    expect(await counts(gone.id)).toEqual({ branches: 0, entitlements: 0, audit: 0 });
  });

  it('a clinic of another tenant is untouched by --org', async () => {
    const a = await v05Clinic('t1');
    const b = await v05Clinic('t2');
    await migrateExistingOrgs(db, args({}, a.id), { now: NOW });
    expect(await counts(b.id)).toEqual({ branches: 0, entitlements: 0, audit: 0 });
    expect((await rows(b.id)).floors.every((f) => f.branchId === null)).toBe(true);
  });
});

describe('refusals and exit codes', () => {
  it('an unknown or deleted --org is exit 3 and writes nothing', async () => {
    const c = await v05Clinic('gone');
    await db.organization.update({ where: { id: c.id }, data: { deletedAt: NOW } });
    for (const ref of ['no-such-clinic', c.id]) {
      const run = io();
      expect(await runCli(['--org', ref, '--confirm'], {}, db, run.sink)).toBe(3);
      expect(run.lines.err.join('\n')).toMatch(/не знайдено/);
    }
    expect(await counts(c.id)).toEqual({ branches: 0, entitlements: 0, audit: 0 });
  });

  it('bad arguments are exit 2 with the usage', async () => {
    const run = io();
    expect(await runCli([], {}, db, run.sink)).toBe(2);
    expect(run.lines.err.join('\n')).toContain('Usage: migrate-existing-org');
  });

  it('without --confirm (any environment) shows the plan, writes nothing and exits 3', async () => {
    const c = await v05Clinic('prod');
    const run = io();
    expect(await runCli(['--org', c.id], {}, db, run.sink)).toBe(3);
    expect(await runCli(['--org', c.id], { NODE_ENV: 'production' }, db, io().sink)).toBe(3);
    expect(await counts(c.id)).toEqual({ branches: 0, entitlements: 0, audit: 0 });
    expect(run.lines.out.join('\n')).toContain('буде зроблено');
    expect(run.lines.err.join('\n')).toContain('--confirm');
    // The environment name is not case sensitive.
    expect(await runCli(['--org', c.id], { NODE_ENV: ' Production ' }, db, io().sink)).toBe(3);
  });

  it('production: --dry-run is fine, --confirm applies', async () => {
    const c = await v05Clinic('prod2');
    expect(
      await runCli(['--org', c.id, '--dry-run'], { NODE_ENV: 'production' }, db, io().sink),
    ).toBe(0);
    expect(await counts(c.id)).toEqual({ branches: 0, entitlements: 0, audit: 0 });
    expect(
      await runCli(['--org', c.id, '--confirm'], { NODE_ENV: 'production' }, db, io().sink),
    ).toBe(0);
    expect(await counts(c.id)).toEqual({ branches: 1, entitlements: 1, audit: 1 });
  });

  it('production without --confirm and nothing to do is exit 0', async () => {
    const c = await v05Clinic('prod3');
    await runCli(['--org', c.id, '--confirm'], {}, db, io().sink);
    expect(await runCli(['--org', c.id], { NODE_ENV: 'production' }, db, io().sink)).toBe(0);
  });

  it('the output carries ids, names and numbers only, no secrets', async () => {
    const c = await v05Clinic('out');
    const run = io();
    await runCli(['--org', c.id, '--confirm'], {}, db, run.sink);
    const text = [...run.lines.out, ...run.lines.err].join('\n');
    expect(text).not.toMatch(/mig24out(t1|t2)|passwordHash|argon|DATABASE_URL|postgres/i);
  });
});

describe('fingerprint', () => {
  const take = (id: string) => db.$transaction((tx) => fingerprint(tx, id));

  it('ignores what the live server changes: heartbeat, sign-in counters, updatedAt of those rows', async () => {
    const c = await v05Clinic('fp');
    const before = await take(c.id);
    await db.screen.updateMany({
      where: { organizationId: c.id },
      data: { lastSeenAt: new Date('2026-12-15T10:05:00Z') },
    });
    await db.user.updateMany({
      where: { organizationId: c.id },
      data: { failedAttempts: 3, lockedUntil: new Date('2026-12-15T10:10:00Z') },
    });
    expect(await take(c.id)).toEqual(before);
  });

  it('still sees a real change of the clinic data', async () => {
    const c = await v05Clinic('fp2');
    const before = await take(c.id);
    await db.screen.updateMany({ where: { organizationId: c.id }, data: { name: 'Інша назва' } });
    const afterScreen = await take(c.id);
    expect(afterScreen.hashes.Screen).not.toBe(before.hashes.Screen);
    await db.user.updateMany({ where: { organizationId: c.id }, data: { role: 'viewer' } });
    expect((await take(c.id)).hashes.User).not.toBe(afterScreen.hashes.User);
    await db.doctor.updateMany({ where: { organizationId: c.id }, data: { note: 'x' } });
    expect((await take(c.id)).hashes.Doctor).not.toBe(before.hashes.Doctor);
  });
});

describe('failure in the middle', () => {
  it('rolls the whole run back: every step of the second clinic, and the first clinic too', async () => {
    const a = await v05Clinic('r1');
    const b = await v05Clinic('r2');
    const beforeA = await rows(a.id);
    const beforeB = await rows(b.id);
    for (const step of ['branch', 'backfill', 'entitlement', 'audit'] as const) {
      const run = io();
      const code = await runCli(['--all', '--confirm'], {}, db, run.sink, {
        now: NOW,
        onStep: (s, id) => {
          if (s === step && id === b.id) throw new Error('boom');
        },
      });
      expect(code, step).toBe(1);
      expect(run.lines.err.join('\n')).toMatch(/Нічого не записано/);
      for (const c of [a, b]) {
        expect(await counts(c.id), `${step} ${c.id}`).toEqual({
          branches: 0,
          entitlements: 0,
          audit: 0,
        });
      }
      expect(await rows(a.id)).toEqual(beforeA);
      expect(await rows(b.id)).toEqual(beforeB);
    }
    // After the failures a clean run still works.
    expect(await runCli(['--all', '--confirm'], {}, db, io().sink, { now: NOW })).toBe(0);
    expect(await counts(a.id)).toEqual({ branches: 1, entitlements: 1, audit: 1 });
  });

  it('a database error prints only its class, never a row or a query', async () => {
    const c = await v05Clinic('err');
    const run = io();
    const code = await runCli(['--org', c.id, '--confirm'], {}, db, run.sink, {
      now: NOW,
      onStep: () => {
        throw new Error(`secret-row ${c.id} SELECT * FROM "User"`);
      },
    });
    expect(code).toBe(1);
    expect(run.lines.err.join('\n')).not.toMatch(/secret-row|SELECT/);
  });

  it('a connection failure prints the error class, not a fixed guess', async () => {
    const broken = {
      $transaction: async () => {
        throw new TypeError('connect ECONNREFUSED 10.0.0.1:5432 password=hunter2');
      },
    } as unknown as typeof db;
    const run = io();
    expect(await runCli(['--all', '--dry-run'], {}, broken, run.sink)).toBe(1);
    const text = run.lines.err.join('\n');
    expect(text).toContain('TypeError');
    expect(text).not.toMatch(/hunter2|ECONNREFUSED|10\.0\.0\.1/);
  });
});

describe('two runs at once', () => {
  it('end with exactly one branch, one access and one journal row', async () => {
    const c = await v05Clinic('par');
    const other = createPrisma();
    try {
      const results = await Promise.all([
        runCli(['--org', c.id, '--confirm'], {}, db, io().sink, { now: NOW }),
        runCli(['--org', c.id, '--confirm'], {}, other, io().sink, { now: NOW }),
      ]);
      expect(results.every((code) => code === 0 || code === 1)).toBe(true);
      expect(results).toContain(0);
      expect(await counts(c.id)).toEqual({ branches: 1, entitlements: 1, audit: 1 });
      expect(await runCli(['--org', c.id, '--confirm'], {}, db, io().sink)).toBe(0);
      expect(await counts(c.id)).toEqual({ branches: 1, entitlements: 1, audit: 1 });
    } finally {
      await other.$disconnect();
    }
  });
});

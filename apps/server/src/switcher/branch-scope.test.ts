// R2.3 (ADR 0030): floors and doctors belong to a branch; the switcher (X-Branch-Id) filters the
// cabinet; a branch of another organization is refused; the board of a screen does not move.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaPg } from '@prisma/adapter-pg';
import { resolveDatabaseUrl } from '../database-url.js';
import { PrismaClient } from '../generated/prisma/client.js';
import type { PrismaClient as Db } from '../db.js';
import { invalidateEntitlements } from '../platform/entitlements/index.js';
import { ORIGIN, makeKit, type Kit } from '../screens/test-kit.js';

let k: Kit;
let cookie = '';
let otherCookie = '';
let viewerCookie = '';
const br = { a: '', b: '', foreign: '' };
const hours = ['08:00–14:00', '', '', '', ''];

beforeAll(async () => {
  k = await makeKit({ prefix: 'brsc' });
  cookie = await k.login('admin');
  otherCookie = await k.login('other');
  viewerCookie = await k.login('viewer');
}, 600_000);
const wipe = async () => {
  const where = { organizationId: { in: [k.ids.org, k.ids.other] } };
  await k.db.doctor.deleteMany({ where });
  await k.db.screen.deleteMany({ where });
  await k.db.floor.deleteMany({ where });
  await k.db.branch.deleteMany({ where });
};
beforeEach(async () => {
  await wipe();
  k.app.changes.versions.bump(k.ids.org);
  k.app.stateCache.clear();
  // Two branches of the clinic (A is the oldest) and one of the other organization.
  br.a = (await k.db.branch.create({ data: { organizationId: k.ids.org, name: 'A' } })).id;
  await new Promise((r) => setTimeout(r, 5));
  br.b = (await k.db.branch.create({ data: { organizationId: k.ids.org, name: 'B' } })).id;
  br.foreign = (await k.db.branch.create({ data: { organizationId: k.ids.other, name: 'F' } })).id;
});
afterAll(async () => {
  await wipe();
  await k.close();
});

const call = (
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  opts: { branch?: string; payload?: unknown; cookie?: string } = {},
) =>
  k.app.inject({
    method,
    url,
    headers: {
      origin: ORIGIN,
      cookie: opts.cookie ?? cookie,
      ...(opts.branch !== undefined ? { 'x-branch-id': opts.branch } : {}),
    },
    ...(opts.payload !== undefined ? { payload: opts.payload as object } : {}),
  });
const code = (r: { json(): unknown }) => (r.json() as { error: { code: string } }).error.code;
const items = <T>(r: { json(): unknown }) => (r.json() as { items: T[] }).items;
const floorNumbers = async (branch?: string) =>
  items<{ number: number }>(await call('GET', '/api/floors', { ...(branch ? { branch } : {}) }))
    .map((f) => f.number)
    .sort();
const doctorNames = async (branch?: string, q = '') =>
  items<{ name: string }>(await call('GET', `/api/doctors${q}`, { ...(branch ? { branch } : {}) }))
    .map((d) => d.name)
    .sort();
const mkFloor = (number: number, branchId: string | null, org = k.ids.org) =>
  k.db.floor.create({ data: { organizationId: org, number, branchId } });
const mkDoctor = (name: string, floorId: string, branchId: string | null) =>
  k.db.doctor.create({
    data: {
      organizationId: k.ids.org,
      floorId,
      branchId,
      spec: 'Терапевт',
      name,
      cabinet: '1',
      hours,
    },
  });

describe('floors by branch', () => {
  it('the list follows the header; no header = the first (oldest) branch', async () => {
    await mkFloor(1, br.a);
    await mkFloor(2, br.b);
    expect(await floorNumbers()).toEqual([1]);
    expect(await floorNumbers(br.a)).toEqual([1]);
    expect(await floorNumbers(br.b)).toEqual([2]);
  });

  it('a row never assigned (NULL) counts as the first branch only', async () => {
    await mkFloor(1, null);
    await mkFloor(2, br.b);
    expect(await floorNumbers()).toEqual([1]);
    expect(await floorNumbers(br.b)).toEqual([2]);
  });

  it('an empty branch lists nothing', async () => {
    await mkFloor(1, br.a);
    expect(await floorNumbers(br.b)).toEqual([]);
  });

  it('creates in the active branch (default: first)', async () => {
    const def = await call('POST', '/api/floors', { payload: { number: 1, name: 'x' } });
    expect(def.statusCode).toBe(201);
    const inB = await call('POST', '/api/floors', {
      branch: br.b,
      payload: { number: 2, name: 'y' },
    });
    expect(inB.statusCode).toBe(201);
    const rows = await k.db.floor.findMany({
      where: { organizationId: k.ids.org },
      orderBy: { number: 'asc' },
      select: { number: true, branchId: true },
    });
    expect(rows).toEqual([
      { number: 1, branchId: br.a },
      { number: 2, branchId: br.b },
    ]);
  });

  it('edits and deletes only inside the active branch (404 for a floor of another branch)', async () => {
    const f = await mkFloor(5, br.b);
    expect(
      (await call('PATCH', `/api/floors/${f.id}`, { payload: { name: 'z' } })).statusCode,
    ).toBe(404);
    expect((await call('DELETE', `/api/floors/${f.id}`)).statusCode).toBe(404);
    const ok = await call('PATCH', `/api/floors/${f.id}`, { branch: br.b, payload: { name: 'z' } });
    expect(ok.statusCode).toBe(200);
    expect((await call('DELETE', `/api/floors/${f.id}`, { branch: br.b })).statusCode).toBe(204);
  });

  it('refuses a branch of another organization, an unknown id and a bad header', async () => {
    for (const bad of [br.foreign, 'no-such-branch', 'x'.repeat(65)]) {
      for (const [method, url, payload] of [
        ['GET', '/api/floors', undefined],
        ['POST', '/api/floors', { number: 9 }],
        ['GET', '/api/doctors', undefined],
      ] as const) {
        const res = await call(method, url, { branch: bad, payload });
        expect(res.statusCode, `${method} ${url} ${bad}`).toBe(400);
        expect(code(res)).toBe('branch_not_found');
      }
    }
    expect(await k.db.floor.count({ where: { organizationId: k.ids.org } })).toBe(0);
    // and the other way round: the clinic's branch is foreign to the other organization
    const res = await call('GET', '/api/floors', { branch: br.a, cookie: otherCookie });
    expect(code(res)).toBe('branch_not_found');
  });

  it('an organization without branches is not filtered and a header is refused', async () => {
    await k.db.branch.deleteMany({ where: { organizationId: k.ids.org } });
    await mkFloor(1, null);
    expect(await floorNumbers()).toEqual([1]);
    expect(code(await call('GET', '/api/floors', { branch: br.b }))).toBe('branch_not_found');
    const created = await call('POST', '/api/floors', { payload: { number: 2 } });
    expect(created.statusCode).toBe(201);
    const row = await k.db.floor.findFirstOrThrow({
      where: { organizationId: k.ids.org, number: 2 },
    });
    expect(row.branchId).toBeNull();
  });

  it('a viewer reads but cannot write; the filter applies to every role', async () => {
    await mkFloor(1, br.a);
    await mkFloor(2, br.b);
    const res = await call('GET', '/api/floors', { branch: br.b, cookie: viewerCookie });
    expect(items<{ number: number }>(res).map((f) => f.number)).toEqual([2]);
    const w = await call('POST', '/api/floors', {
      branch: br.b,
      cookie: viewerCookie,
      payload: { number: 3 },
    });
    expect(w.statusCode).toBe(403);
  });
});

describe('doctors by branch', () => {
  it('the list follows the header and combines with floor and search', async () => {
    const fa = await mkFloor(1, br.a);
    const fb = await mkFloor(2, br.b);
    await mkDoctor('Алфа', fa.id, br.a);
    await mkDoctor('Бета', fb.id, br.b);
    expect(await doctorNames()).toEqual(['Алфа']);
    expect(await doctorNames(br.b)).toEqual(['Бета']);
    expect(await doctorNames(br.b, `?floorId=${fa.id}`)).toEqual([]);
    expect(await doctorNames(br.b, '?q=бет')).toEqual(['Бета']);
    expect(await doctorNames(br.a, '?q=бет')).toEqual([]);
  });

  it('creates a doctor in the branch of its floor; a floor of another branch is refused', async () => {
    const fa = await mkFloor(1, br.a);
    const fb = await mkFloor(2, br.b);
    const body = (floorId: string) => ({ floorId, spec: 'Терапевт', name: 'Новий', hours });
    const ok = await call('POST', '/api/doctors', { payload: body(fa.id) });
    expect(ok.statusCode).toBe(201);
    const row = await k.db.doctor.findFirstOrThrow({ where: { organizationId: k.ids.org } });
    expect(row.branchId).toBe(br.a);
    const wrong = await call('POST', '/api/doctors', { payload: body(fb.id) });
    expect(wrong.statusCode).toBe(400);
    expect(code(wrong)).toBe('floor_not_found');
    const inB = await call('POST', '/api/doctors', { branch: br.b, payload: body(fb.id) });
    expect(inB.statusCode).toBe(201);
    expect((await k.db.doctor.findFirstOrThrow({ where: { floorId: fb.id } })).branchId).toBe(br.b);
  });

  it('a floor of another organization is still refused', async () => {
    const foreign = await mkFloor(7, br.foreign, k.ids.other);
    const res = await call('POST', '/api/doctors', {
      payload: { floorId: foreign.id, spec: 'Т', name: 'Н', hours },
    });
    expect(code(res)).toBe('floor_not_found');
  });

  it('edits, moves, deletes and reorders only inside the active branch', async () => {
    const fa = await mkFloor(1, br.a);
    const fa2 = await mkFloor(3, br.a);
    const fb = await mkFloor(2, br.b);
    const da = await mkDoctor('Алфа', fa.id, br.a);
    const db_ = await mkDoctor('Бета', fb.id, br.b);
    expect(
      (await call('PATCH', `/api/doctors/${db_.id}`, { payload: { note: 'n' } })).statusCode,
    ).toBe(404);
    expect((await call('DELETE', `/api/doctors/${db_.id}`)).statusCode).toBe(404);
    // moving a doctor to a floor of another branch is refused; within the branch it works
    const cross = await call('PATCH', `/api/doctors/${da.id}`, { payload: { floorId: fb.id } });
    expect(code(cross)).toBe('floor_not_found');
    const within = await call('PATCH', `/api/doctors/${da.id}`, { payload: { floorId: fa2.id } });
    expect(within.statusCode).toBe(200);
    expect((await k.db.doctor.findUniqueOrThrow({ where: { id: da.id } })).branchId).toBe(br.a);
    const reorder = await call('POST', '/api/doctors/reorder', {
      payload: { floorId: fb.id, ids: [db_.id] },
    });
    expect(code(reorder)).toBe('floor_not_found');
    expect((await call('DELETE', `/api/doctors/${db_.id}`, { branch: br.b })).statusCode).toBe(204);
  });

  it('export reads the list of the active branch (what the Excel file contains)', async () => {
    const fa = await mkFloor(1, br.a);
    const fb = await mkFloor(2, br.b);
    await mkDoctor('Алфа', fa.id, br.a);
    await mkDoctor('Бета', fb.id, br.b);
    const rows = items<{ name: string; floorId: string }>(
      await call('GET', '/api/doctors', { branch: br.b }),
    );
    expect(rows.map((d) => [d.name, d.floorId])).toEqual([['Бета', fb.id]]);
  });
});

describe('Excel import into a branch', () => {
  const row = (n: number, over: Record<string, unknown> = {}) => ({
    row: n,
    spec: 'Терапевт',
    name: `Лікар ${n}`,
    cabinet: String(n),
    floor: null,
    hours: ['', '', '', '', ''],
    note: '',
    isOff: null,
    ...over,
  });
  const run = async (rows: unknown[], branch: string | undefined, extra: object = {}) => {
    const body = { rows, ...extra };
    const prev = await call('POST', '/api/doctors/import/preview', {
      ...(branch ? { branch } : {}),
      payload: body,
    });
    expect(prev.statusCode).toBe(200);
    const token = (prev.json() as { previewToken: string }).previewToken;
    return call('POST', '/api/doctors/import', {
      ...(branch ? { branch } : {}),
      payload: { ...body, previewToken: token },
    });
  };

  it('adds doctors to the floors of the active branch and stamps the branch', async () => {
    await mkFloor(1, br.a);
    await mkFloor(2, br.b);
    const res = await run([row(1, { floor: 2 }), row(2)], br.b);
    expect(res.statusCode).toBe(200);
    const docs = await k.db.doctor.findMany({ where: { organizationId: k.ids.org } });
    expect(docs).toHaveLength(2);
    expect(docs.every((d) => d.branchId === br.b)).toBe(true);
    expect(await doctorNames(br.a)).toEqual([]);
  });

  it('a floor number that exists only in another branch is an error', async () => {
    await mkFloor(1, br.a);
    await mkFloor(2, br.b);
    const prev = await call('POST', '/api/doctors/import/preview', {
      payload: { rows: [row(1, { floor: 2 })] },
    });
    const body = prev.json() as { summary: { errors: number }; errors: { code: string }[] };
    expect(body.summary.errors).toBe(1);
    expect(body.errors[0]!.code).toBe('floor_unknown');
  });

  it('"remove missing" never touches the doctors of another branch', async () => {
    const fa = await mkFloor(1, br.a);
    const fb = await mkFloor(2, br.b);
    await mkDoctor('Алфа Окремий', fa.id, br.a);
    await mkDoctor('Бета Окремий', fb.id, br.b);
    const res = await run([row(1)], br.b, { deleteMissing: true });
    expect(res.statusCode).toBe(200);
    expect(await doctorNames(br.a)).toEqual(['Алфа Окремий']);
    expect(await doctorNames(br.b)).toEqual(['Лікар 1']);
  });

  it('an empty branch (no floors) says to add a floor first', async () => {
    await mkFloor(1, br.a);
    const res = await call('POST', '/api/doctors/import/preview', {
      branch: br.b,
      payload: { rows: [row(1)] },
    });
    expect(res.statusCode).toBe(409);
    expect(code(res)).toBe('no_floors');
  });

  it('refuses a foreign branch and a token of another branch goes stale', async () => {
    await mkFloor(1, br.a);
    await mkFloor(2, br.b);
    const foreign = await call('POST', '/api/doctors/import/preview', {
      branch: br.foreign,
      payload: { rows: [row(1)] },
    });
    expect(code(foreign)).toBe('branch_not_found');
    const prevA = await call('POST', '/api/doctors/import/preview', {
      branch: br.a,
      payload: { rows: [row(1)] },
    });
    const token = (prevA.json() as { previewToken: string }).previewToken;
    const commitB = await call('POST', '/api/doctors/import', {
      branch: br.b,
      payload: { rows: [row(1)], previewToken: token },
    });
    expect(commitB.statusCode).toBe(409);
    expect(code(commitB)).toBe('import_stale');
  });
});

describe('screens are a setting of the whole clinic', () => {
  it('a screen can be paired to, and moved to, a floor of any branch', async () => {
    const fa = await mkFloor(1, br.a);
    const fb = await mkFloor(2, br.b);
    // The cabinet is on branch A (the default) and still binds the screen to the floor of branch B.
    const { id } = await k.pairScreen('Філіал', fb.id);
    const moved = await call('PATCH', `/api/screens/${id}`, { payload: { floorId: fa.id } });
    expect(moved.statusCode).toBe(200);
    const back = await call('PATCH', `/api/screens/${id}`, {
      branch: br.a,
      payload: { floorId: fb.id },
    });
    expect(back.statusCode).toBe(200);
    expect((await k.db.screen.findUniqueOrThrow({ where: { id } })).floorId).toBe(fb.id);
  });

  it('the list of screens is not narrowed by the branch header', async () => {
    const fb = await mkFloor(2, br.b);
    await k.pairScreen('Y', fb.id);
    const res = await call('GET', '/api/screens', { branch: br.a });
    expect(res.statusCode).toBe(200);
    expect(items<{ name: string }>(res).map((x) => x.name)).toContain('Y');
  });
});

describe('the access (Entitlement.branchIds) limits the branches of the data routes', () => {
  const grant = async (branchIds: string[]) => {
    await k.db.entitlement.deleteMany({ where: { organizationId: k.ids.org } });
    await k.db.entitlement.create({
      data: {
        organizationId: k.ids.org,
        productCode: 'medical',
        limits: { screens: 5, branches: 5, users: 5 },
        branchIds,
        startsAt: new Date(Date.now() - 86_400_000),
        endsAt: new Date(Date.now() + 30 * 86_400_000),
        status: 'active',
        createdBy: 'system',
      },
    });
    invalidateEntitlements(k.ids.org);
  };
  afterEach(async () => {
    await k.db.entitlement.deleteMany({ where: { organizationId: k.ids.org } });
    invalidateEntitlements(k.ids.org);
  });

  it('a set [B]: header A is refused, B works, no header means B', async () => {
    await grant([br.b]);
    await mkFloor(1, br.a);
    await mkFloor(2, br.b);
    const refused = await call('GET', '/api/floors', { branch: br.a });
    expect(refused.statusCode).toBe(400);
    expect(code(refused)).toBe('branch_not_found');
    expect(code(await call('POST', '/api/floors', { branch: br.a, payload: { number: 9 } }))).toBe(
      'branch_not_found',
    );
    expect(await floorNumbers(br.b)).toEqual([2]);
    expect(await floorNumbers()).toEqual([2]);
    const created = await call('POST', '/api/floors', { payload: { number: 3 } });
    expect(created.statusCode).toBe(201);
    expect((await k.db.floor.findFirstOrThrow({ where: { number: 3 } })).branchId).toBe(br.b);
  });

  it('a set [A] (the oldest): header B is refused, A and no header work', async () => {
    await grant([br.a]);
    await mkFloor(1, br.a);
    expect((await call('GET', '/api/floors', { branch: br.b })).statusCode).toBe(400);
    expect(await floorNumbers(br.a)).toEqual([1]);
    expect(await floorNumbers()).toEqual([1]);
  });

  it('rows never assigned (NULL) stay with the oldest branch, not with the allowed one', async () => {
    await grant([br.b]);
    await mkFloor(1, null);
    await mkFloor(2, br.b);
    expect(await floorNumbers()).toEqual([2]);
  });

  it('an empty set means every branch; a set of no existing branch gives none', async () => {
    await grant([]);
    await mkFloor(1, br.a);
    await mkFloor(2, br.b);
    expect(await floorNumbers(br.b)).toEqual([2]);
    expect(await floorNumbers(br.a)).toEqual([1]);
    await grant(['gone-branch']);
    expect(code(await call('GET', '/api/floors'))).toBe('branch_not_found');
  });
});

describe('the board does not move with the switcher', () => {
  it('a screen sees its own floor whatever branch the cabinet has selected', async () => {
    const fb = await mkFloor(2, br.b);
    const fa = await mkFloor(1, br.a);
    await mkDoctor('Алфа', fa.id, br.a);
    await mkDoctor('Бета', fb.id, br.b);
    const { token } = await k.pairScreen('B-screen', fb.id);
    const state = async () => {
      const res = await k.player('GET', '/api/player/state', { token });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { doctors: { name: string }[]; floors?: { number: number }[] };
      return JSON.stringify({ d: body.doctors.map((d) => d.name), f: body.floors });
    };
    const before = await state();
    expect(before).toContain('Бета');
    expect(before).not.toContain('Алфа');
    // The cabinet browses branch A, then B, then A: reads change nothing on the board.
    await call('GET', '/api/doctors', { branch: br.a });
    await call('GET', '/api/floors', { branch: br.a });
    expect(await state()).toBe(before);
    await call('GET', '/api/doctors', { branch: br.b });
    expect(await state()).toBe(before);
  });

  it('a screen with no floor shows every floor of the organization (all branches)', async () => {
    const fa = await mkFloor(1, br.a);
    const fb = await mkFloor(2, br.b);
    await mkDoctor('Алфа', fa.id, br.a);
    await mkDoctor('Бета', fb.id, br.b);
    const { token } = await k.pairScreen('All', null);
    const res = await k.player('GET', '/api/player/state', { token, bumpFirst: true });
    const names = (res.json() as { doctors: { name: string }[] }).doctors.map((d) => d.name).sort();
    expect(names).toEqual(['Алфа', 'Бета']);
  });
});

describe('queries of /api/player/state', () => {
  it('the board never reads branches; a warm request stays within 3 queries', async () => {
    const queries: string[] = [];
    const logging = new PrismaClient({
      adapter: new PrismaPg({ connectionString: resolveDatabaseUrl() }),
      log: [{ emit: 'event', level: 'query' }],
    });
    logging.$on('query', (e) => queries.push(e.query));
    const fb = await mkFloor(2, br.b);
    await mkDoctor('Бета', fb.id, br.b);
    await mkDoctor('Гама', fb.id, br.b);
    const { token } = await k.pairScreen('Q', fb.id);
    const kit2 = await makeKit({
      prefix: 'brsc',
      shared: { db: logging as unknown as Db, ids: k.ids },
    });
    try {
      kit2.app.stateCache.clear();
      queries.length = 0;
      const cold = await kit2.player('GET', '/api/player/state', { token, bumpFirst: true });
      expect(cold.statusCode).toBe(200);
      // The board is bound to the floor of the screen: nothing of it touches a branch.
      expect(queries.filter((q) => /"Branch"|branchId/.test(q))).toEqual([]);
      // The cold build is the existing state builder (not changed by branches); the cache answers
      // the next request with the screen lookup only.
      queries.length = 0;
      const warm = await kit2.player('GET', '/api/player/state', { token });
      expect(warm.statusCode).toBe(200);
      expect(queries.length, queries.join('\n---\n')).toBeLessThanOrEqual(3);
    } finally {
      await kit2.close();
      await logging.$disconnect();
    }
  });
});

describe('database guards', () => {
  it('the composite foreign key refuses a branch of another organization', async () => {
    const f = await mkFloor(1, br.a);
    await expect(
      k.db.floor.update({ where: { id: f.id }, data: { branchId: br.foreign } }),
    ).rejects.toThrow();
    const d = await mkDoctor('X', f.id, br.a);
    await expect(
      k.db.doctor.update({ where: { id: d.id }, data: { branchId: br.foreign } }),
    ).rejects.toThrow();
  });

  it('a branch with floors cannot be deleted (Restrict), an empty one can', async () => {
    await mkFloor(1, br.a);
    await expect(k.db.branch.delete({ where: { id: br.a } })).rejects.toThrow();
    await k.db.branch.delete({ where: { id: br.b } });
  });
});

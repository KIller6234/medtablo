// КК-6 (ADR 0041): an editor or viewer limited to some branches sees and writes only their data,
// on every route that carries branch data. Owner and admin cannot be limited.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { makeKit, ORIGIN, type Kit } from '../screens/test-kit.js';
import { hashToken } from '../auth/token.js';

let k: Kit;
const cookie: Record<string, string> = {};
const br = { a: '', b: '', foreign: '' };
const fl = { a: '', b: '' };
const doc = { a: '', b: '' };
const ids: Record<string, string> = {};
const hours = ['08:00–14:00', '', '', '', ''];

const orgs = () => ({ organizationId: { in: [k.ids.org, k.ids.other] } });
const wipe = async () => {
  await k.db.invitation.deleteMany({ where: orgs() });
  await k.db.doctor.deleteMany({ where: orgs() });
  await k.db.screen.deleteMany({ where: orgs() });
  await k.db.floor.deleteMany({ where: orgs() });
  await k.db.entitlement.deleteMany({ where: orgs() });
  await k.db.branch.deleteMany({ where: orgs() });
  await k.db.settings.deleteMany({ where: orgs() });
  await k.db.language.deleteMany({ where: orgs() });
  await k.db.user.deleteMany({ where: { ...orgs(), login: { startsWith: 'kk6-new' } } });
};

beforeAll(async () => {
  k = await makeKit({ prefix: 'kk6', app: { tickerRateLimit: { max: 1000, windowMs: 60_000 } } });
  for (const who of ['admin', 'editor', 'viewer', 'other']) cookie[who] = await k.login(who);
  for (const who of ['admin', 'editor', 'viewer', 'other'])
    ids[who] = (await k.db.user.findUniqueOrThrow({ where: { login: `kk6-${who}` } })).id;
}, 600_000);
afterAll(async () => {
  await wipe();
  await k.close();
});

const restrict = (who: 'editor' | 'viewer', branchIds: string[]) =>
  k.db.user.update({ where: { id: ids[who]! }, data: { branchIds } });

beforeEach(async () => {
  await wipe();
  k.clock.advance(2 * 3_600_000);
  k.app.changes.versions.bump(k.ids.org);
  const mk = async (organizationId: string, name: string) => {
    const row = await k.db.branch.create({ data: { organizationId, name } });
    await new Promise((r) => setTimeout(r, 5));
    return row.id;
  };
  br.a = await mk(k.ids.org, 'A');
  br.b = await mk(k.ids.org, 'B');
  br.foreign = await mk(k.ids.other, 'F');
  for (const key of ['a', 'b'] as const) {
    const n = key === 'a' ? 1 : 2;
    fl[key] = (
      await k.db.floor.create({
        data: {
          organizationId: k.ids.org,
          number: n,
          branchId: br[key],
          shelter: `shelter-${key}`,
        },
      })
    ).id;
    doc[key] = (
      await k.db.doctor.create({
        data: {
          organizationId: k.ids.org,
          floorId: fl[key],
          branchId: br[key],
          spec: 'Терапевт',
          name: `Лікар ${key}`,
          hours,
        },
      })
    ).id;
  }
  await restrict('editor', [br.b]);
  await restrict('viewer', [br.b]);
});

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const call = async (
  who: string,
  method: Method,
  url: string,
  payload?: unknown,
  branch?: string,
) => {
  const res = await k.app.inject({
    method,
    url,
    headers: {
      origin: ORIGIN,
      cookie: cookie[who]!,
      ...(branch ? { 'x-branch-id': branch } : {}),
    },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
  await k.app.auditIdle();
  return res;
};
type Res = Awaited<ReturnType<typeof call>>;
const code = (r: Res) => (r.json() as { error: { code: string } }).error.code;
const items = <T = { id: string }>(r: Res) => (r.json() as { items: T[] }).items;
const idsOf = (r: Res) =>
  items(r)
    .map((x) => x.id)
    .sort();

const row = (name: string) => ({
  row: 1,
  spec: 'Терапевт',
  name,
  cabinet: '1',
  floor: null,
  hours: ['', '', '', '', ''],
  note: '',
  isOff: null,
});

describe('floors and doctors', () => {
  it('lists only the own branch, with and without the header', async () => {
    for (const who of ['editor', 'viewer']) {
      expect(idsOf(await call(who, 'GET', '/api/floors'))).toEqual([fl.b]);
      expect(idsOf(await call(who, 'GET', '/api/doctors'))).toEqual([doc.b]);
      expect(idsOf(await call(who, 'GET', '/api/floors?scope=all'))).toEqual([fl.b]);
    }
  });

  it('refuses the header of a foreign branch and of a foreign organization on every route', async () => {
    const calls: [Method, string, unknown?][] = [
      ['GET', '/api/floors'],
      ['POST', '/api/floors', { number: 9 }],
      ['PATCH', `/api/floors/${fl.a}`, { name: 'x' }],
      ['DELETE', `/api/floors/${fl.a}`],
      ['GET', '/api/doctors'],
      ['POST', '/api/doctors', { floorId: fl.a, spec: 'Т', name: 'Н', hours }],
      ['PATCH', `/api/doctors/${doc.a}`, { note: 'x' }],
      ['DELETE', `/api/doctors/${doc.a}`],
      ['POST', '/api/doctors/reorder', { floorId: fl.a, ids: [doc.a] }],
      ['POST', '/api/doctors/import/preview', { rows: [row('Н')] }],
      ['POST', '/api/doctors/import', { rows: [row('Н')], previewToken: 'x'.repeat(64) }],
    ];
    for (const branch of [br.a, br.foreign]) {
      for (const [method, url, payload] of calls) {
        const res = await call('editor', method, url, payload, branch);
        expect(res.statusCode, `${method} ${url}`).toBe(400);
        expect(code(res)).toBe('branch_not_found');
      }
    }
  });

  it('cannot touch rows of a foreign branch by id', async () => {
    const patchFloor = await call('editor', 'PATCH', `/api/floors/${fl.a}`, { name: 'x' });
    expect(patchFloor.statusCode).toBe(404);
    expect((await call('editor', 'DELETE', `/api/floors/${fl.a}`)).statusCode).toBe(404);
    const patchDoc = await call('editor', 'PATCH', `/api/doctors/${doc.a}`, { note: 'x' });
    expect(patchDoc.statusCode).toBe(404);
    expect((await call('editor', 'DELETE', `/api/doctors/${doc.a}`)).statusCode).toBe(404);
    const add = await call('editor', 'POST', '/api/doctors', {
      floorId: fl.a,
      spec: 'Т',
      name: 'Н',
      hours,
    });
    expect(code(add)).toBe('floor_not_found');
    const move = await call('editor', 'PATCH', `/api/doctors/${doc.b}`, { floorId: fl.a });
    expect(code(move)).toBe('floor_not_found');
    const reorder = await call('editor', 'POST', '/api/doctors/reorder', {
      floorId: fl.a,
      ids: [doc.a],
    });
    expect(code(reorder)).toBe('floor_not_found');
    expect(await k.db.doctor.count({ where: { id: doc.a, note: '' } })).toBe(1);
  });

  it('import with "remove missing" stays inside the own branch', async () => {
    const body = { rows: [row('Новий Лікар')], deleteMissing: true };
    const preview = await call('editor', 'POST', '/api/doctors/import/preview', body);
    expect(preview.statusCode).toBe(200);
    expect(preview.body).not.toContain('Лікар a');
    const { previewToken } = preview.json() as { previewToken: string };
    const done = await call('editor', 'POST', '/api/doctors/import', { ...body, previewToken });
    expect(done.statusCode).toBe(200);
    expect(await k.db.doctor.count({ where: { id: doc.a } })).toBe(1);
    expect(await k.db.doctor.count({ where: { id: doc.b } })).toBe(0);
  });

  it('intersects with the branches of the access, and an empty intersection gives nothing', async () => {
    await k.db.entitlement.create({
      data: {
        organizationId: k.ids.org,
        productCode: 'medical',
        limits: { screens: 9, branches: 9, users: 9 },
        branchIds: [br.a],
        startsAt: new Date(k.clock.now() - 86_400_000),
        endsAt: new Date(k.clock.now() + 30 * 86_400_000),
        status: 'active',
        createdBy: 'system',
      },
    });
    for (const url of ['/api/floors', '/api/doctors']) {
      expect(code(await call('editor', 'GET', url)), url).toBe('branch_not_found');
    }
    for (const url of ['/api/floors?scope=all', '/api/screens']) {
      expect(items(await call('editor', 'GET', url)), url).toEqual([]);
    }
    const sw = (await call('editor', 'GET', '/api/switcher')).json() as {
      branches: unknown[];
      selected: { branchId: string | null };
    };
    expect(sw.branches).toEqual([]);
    expect(sw.selected.branchId).toBeNull();
  });

  it('a list that names only vanished branches gives nothing, not everything', async () => {
    await restrict('editor', ['gone']);
    expect(code(await call('editor', 'GET', '/api/floors'))).toBe('branch_not_found');
    expect(items(await call('editor', 'GET', '/api/screens'))).toEqual([]);
    // Even when the clinic has no branch left at all.
    await k.db.doctor.deleteMany({ where: orgs() });
    await k.db.floor.updateMany({ where: orgs(), data: { branchId: null } });
    await k.db.branch.deleteMany({ where: orgs() });
    expect(code(await call('editor', 'GET', '/api/floors'))).toBe('branch_not_found');
    expect(items(await call('editor', 'GET', '/api/floors?scope=all'))).toEqual([]);
  });

  it('owner and admin are never limited, even with a stored list', async () => {
    await k.db.user.update({ where: { id: ids.admin! }, data: { branchIds: [br.b] } });
    expect(idsOf(await call('admin', 'GET', '/api/floors'))).toEqual([fl.a]);
    expect(idsOf(await call('admin', 'GET', '/api/floors?scope=all'))).toEqual([fl.a, fl.b].sort());
    await k.db.user.update({ where: { id: ids.admin! }, data: { branchIds: [] } });
  });
});

describe('switcher', () => {
  it('offers only the own branches and ignores a saved foreign choice', async () => {
    const sw = (await call('viewer', 'GET', `/api/switcher?branch=${br.a}`)).json() as {
      branches: { id: string }[];
      selected: { branchId: string };
    };
    expect(sw.branches.map((b) => b.id)).toEqual([br.b]);
    expect(sw.selected.branchId).toBe(br.b);
  });
});

describe('screens', () => {
  const screen = async (name: string, floorId: string | null, branchId: string | null = null) =>
    (
      await k.db.screen.create({
        data: {
          organizationId: k.ids.org,
          name,
          floorId,
          branchId,
          tokenHash: hashToken(`${name}-${Math.random()}`),
        },
      })
    ).id;

  it('lists and changes only the screens on floors of the own branches', async () => {
    const a = await screen('a', fl.a);
    const b = await screen('b', fl.b);
    const all = await screen('all', null);
    const tagged = await screen('tagged', fl.b, br.a);
    expect(idsOf(await call('editor', 'GET', '/api/screens'))).toEqual([b]);
    expect(idsOf(await call('admin', 'GET', '/api/screens'))).toEqual([a, all, b, tagged].sort());
    for (const id of [a, all, tagged]) {
      expect((await call('editor', 'PATCH', `/api/screens/${id}`, { name: 'x' })).statusCode).toBe(
        404,
      );
      expect((await call('editor', 'DELETE', `/api/screens/${id}`)).statusCode).toBe(404);
    }
    expect(await k.db.screen.count({ where: { id: { in: [a, all, tagged] } } })).toBe(3);
    expect(code(await call('editor', 'PATCH', `/api/screens/${b}`, { floorId: fl.a }))).toBe(
      'floor_not_found',
    );
    const widen = await call('editor', 'PATCH', `/api/screens/${b}`, { floorId: null });
    expect(widen.statusCode).toBe(403);
    expect(code(widen)).toBe('branch_forbidden');
    expect((await call('editor', 'PATCH', `/api/screens/${b}`, { name: 'ok' })).statusCode).toBe(
      200,
    );
    expect((await call('editor', 'DELETE', `/api/screens/${b}`)).statusCode).toBe(204);
  });

  it('a viewer sees the same list; unpair stays with administrators', async () => {
    const b = await screen('b', fl.b);
    await screen('a', fl.a);
    expect(idsOf(await call('viewer', 'GET', '/api/screens'))).toEqual([b]);
    expect((await call('editor', 'POST', `/api/screens/${b}/unpair`)).statusCode).toBe(403);
  });

  it('pairs only to a floor of the own branches', async () => {
    const pair = async (floorId: string | null) => {
      const { code: pc } = await k.request();
      return call('editor', 'POST', '/api/screens/pair', { code: pc, name: 'n', floorId });
    };
    expect(code(await pair(null))).toBe('branch_forbidden');
    expect(code(await pair(fl.a))).toBe('floor_not_found');
    expect(await k.db.screen.count({ where: orgs() })).toBe(0);
    expect((await pair(fl.b)).statusCode).toBe(201);
  });

  it('a user limited to every branch is not narrowed', async () => {
    await restrict('editor', [br.a, br.b]);
    const all = await screen('all', null);
    expect(idsOf(await call('editor', 'GET', '/api/screens'))).toEqual([all]);
    expect(idsOf(await call('editor', 'GET', '/api/floors?scope=all'))).toEqual(
      [fl.a, fl.b].sort(),
    );
  });
});

describe('translations', () => {
  beforeEach(async () => {
    await k.db.language.upsert({
      where: { organizationId_code: { organizationId: k.ids.org, code: 'en' } },
      create: { organizationId: k.ids.org, code: 'en', name: 'English' },
      update: {},
    });
  });

  it('shows and counts only the own branches', async () => {
    const res = await call('viewer', 'GET', '/api/languages/en/translations');
    const body = res.json() as { doctors: { id: string }[]; floors: { id: string }[] };
    expect(body.doctors.map((d) => d.id)).toEqual([doc.b]);
    expect(body.floors.map((f) => f.id)).toEqual([fl.b]);
    const list = items<{ code: string; floors: { total: number } }>(
      await call('viewer', 'GET', '/api/languages'),
    );
    const own = list.find((l) => l.code === 'en')!.floors.total;
    const all = items<{ code: string; floors: { total: number } }>(
      await call('admin', 'GET', '/api/languages'),
    ).find((l) => l.code === 'en')!.floors.total;
    expect(own * 2).toBe(all);
  });

  it('refuses to translate a foreign row and writes nothing', async () => {
    for (const patch of [
      { doctors: [{ id: doc.a, name: 'X' }] },
      { floors: [{ id: fl.a, shelter: 'X' }] },
      {
        doctors: [
          { id: doc.b, name: 'Y' },
          { id: doc.a, name: 'X' },
        ],
      },
    ]) {
      const res = await call('editor', 'PATCH', '/api/languages/en/translations', patch);
      expect(res.statusCode).toBe(404);
    }
    const rows = await k.db.doctor.findMany({ where: orgs(), select: { translations: true } });
    expect(rows.map((r) => r.translations)).toEqual([{}, {}]);
    const ok = await call('editor', 'PATCH', '/api/languages/en/translations', {
      doctors: [{ id: doc.b, name: 'Y' }],
    });
    expect(ok.statusCode).toBe(200);
  });
});

describe('ticker zones', () => {
  const body = (floorIds: string[]) => ({
    enabled: true,
    speed: 'normal',
    texts: { uk: 'Текст' },
    floorIds,
    from: null,
    to: null,
  });
  const stored = async () =>
    (
      (await k.db.settings.findFirstOrThrow({ where: { organizationId: k.ids.org } }))
        .langRotation as { ticker: { floorIds: string[] } }
    ).ticker.floorIds.sort();

  const seen = async (who: string) =>
    (await call(who, 'GET', '/api/settings/ticker')).json() as {
      floorIds: string[];
      readOnly?: boolean;
      otherZones?: boolean;
    };
  const put = (who: string, floorIds: string[]) =>
    call(who, 'PUT', '/api/settings/ticker', body(floorIds));

  it('a limited account reads it without foreign floors and cannot write it', async () => {
    expect((await put('admin', [fl.a, fl.b])).statusCode).toBe(200);
    for (const who of ['editor', 'viewer']) {
      expect(await seen(who)).toMatchObject({
        floorIds: [fl.b],
        readOnly: true,
        otherZones: true,
      });
    }
    for (const zones of [[fl.b], [], [fl.a]]) {
      const res = await put('editor', zones);
      expect(res.statusCode).toBe(403);
      expect(code(res)).toBe('branch_forbidden');
    }
    expect(await stored()).toEqual([fl.a, fl.b].sort());
  });

  it('zones of other branches only: no foreign id leaves the server', async () => {
    await put('admin', [fl.a]);
    expect(await seen('editor')).toMatchObject({ floorIds: [], otherZones: true });
    const admin = await seen('admin');
    expect(admin.floorIds).toEqual([fl.a]);
    expect(admin.readOnly).toBeUndefined();
  });

  const coverOnlyA = () =>
    k.db.entitlement.create({
      data: {
        organizationId: k.ids.org,
        productCode: 'medical',
        limits: { screens: 9, branches: 9, users: 9 },
        branchIds: [br.a],
        startsAt: new Date(k.clock.now() - 86_400_000),
        endsAt: new Date(k.clock.now() + 30 * 86_400_000),
        status: 'active',
        createdBy: 'system',
      },
    });

  it('an administrator does not lose zones of branches the access does not cover', async () => {
    await put('admin', [fl.a, fl.b]);
    await coverOnlyA();
    const view = await seen('admin');
    expect(view).toMatchObject({ floorIds: [fl.a], otherZones: true });
    expect(view.readOnly).toBeUndefined();
    expect((await put('admin', [fl.a])).statusCode).toBe(200);
    expect(await stored()).toEqual([fl.a, fl.b].sort());
    // Nothing ticked among the visible floors: the hidden zones stay, not "every screen".
    expect((await put('admin', [])).statusCode).toBe(200);
    expect(await stored()).toEqual([fl.b]);
  });

  it('"every screen" clears hidden zones only when it is chosen explicitly', async () => {
    await put('admin', [fl.b]);
    await coverOnlyA();
    const res = await call('admin', 'PUT', '/api/settings/ticker', {
      ...body([]),
      allScreens: true,
    });
    expect(res.statusCode).toBe(200);
    expect(await stored()).toEqual([]);
    expect((await seen('admin')).otherZones).toBeUndefined();
  });

  it('an editor limited to every branch writes as before', async () => {
    await restrict('editor', [br.a, br.b]);
    expect((await put('editor', [fl.a])).statusCode).toBe(200);
    expect((await seen('editor')).readOnly).toBeUndefined();
  });
});

describe('test alert', () => {
  const test = (who: string, mode: string) =>
    call(who, 'POST', '/api/settings/alerts/test', { mode });
  const allowed = async (who: string) =>
    (
      (await call(who, 'GET', '/api/settings/alerts/status')).json() as {
        testStartAllowed?: boolean;
      }
    ).testStartAllowed;

  it('a limited editor cannot start it (it shows on every screen) but may end it', async () => {
    for (const mode of ['yellow', 'red']) {
      const res = await test('editor', mode);
      expect(res.statusCode).toBe(403);
      expect(code(res)).toBe('branch_forbidden');
    }
    expect(await allowed('editor')).toBe(false);
    expect(await allowed('admin')).toBeUndefined();
    expect((await test('admin', 'red')).statusCode).toBe(200);
    const off = await test('editor', 'off');
    expect(off.statusCode).toBe(200);
    expect((off.json() as { level: string }).level).toBe('none');
  });
});

describe('lists for the whole clinic', () => {
  const list = async (who: string) =>
    (await call(who, 'GET', '/api/floors?scope=all')).json() as {
      items: { id: string }[];
      allFloorsAllowed?: boolean;
    };

  it('says that "all floors" is not offered to a limited account', async () => {
    expect((await list('editor')).allFloorsAllowed).toBe(false);
    expect((await list('admin')).allFloorsAllowed).toBeUndefined();
  });

  it('keeps to the branches of the access for an unlimited account too', async () => {
    await k.db.entitlement.create({
      data: {
        organizationId: k.ids.org,
        productCode: 'medical',
        limits: { screens: 9, branches: 9, users: 9 },
        branchIds: [br.a],
        startsAt: new Date(k.clock.now() - 86_400_000),
        endsAt: new Date(k.clock.now() + 30 * 86_400_000),
        status: 'active',
        createdBy: 'system',
      },
    });
    const res = await list('admin');
    expect(res.items.map((f) => f.id)).toEqual([fl.a]);
    expect(res.allFloorsAllowed).toBeUndefined();
  });

  it('reorder answers a doctor of another branch like an unknown one', async () => {
    const reorder = (ids: string[]) =>
      call('editor', 'POST', '/api/doctors/reorder', { floorId: fl.b, ids });
    const foreign = await reorder([doc.b, doc.a]);
    const unknown = await reorder([doc.b, 'nope']);
    expect([foreign.statusCode, code(foreign)]).toEqual([unknown.statusCode, code(unknown)]);
    expect(foreign.statusCode).toBe(404);
  });
});

describe('managing the list', () => {
  const set = (who: string, target: string, branchIds: unknown) =>
    call(who, 'PUT', `/api/users/${target}/branches`, { branchIds });

  it('an admin sets it, it applies without a new sign-in and is journalled', async () => {
    const res = await set('admin', ids.editor!, [br.a, br.a]);
    expect(res.statusCode).toBe(200);
    expect((res.json() as { branchIds: string[] }).branchIds).toEqual([br.a]);
    expect(idsOf(await call('editor', 'GET', '/api/floors'))).toEqual([fl.a]);
    const log = await k.db.auditLog.findFirstOrThrow({
      where: { organizationId: k.ids.org, action: 'branches_change' },
    });
    expect(log.entityId).toBe(ids.editor);
    expect(log.details).toMatchObject({ branchIds: { from: [br.b], to: [br.a] } });
    expect((await set('admin', ids.editor!, [])).statusCode).toBe(200);
    expect(idsOf(await call('editor', 'GET', '/api/floors?scope=all'))).toEqual(
      [fl.a, fl.b].sort(),
    );
  });

  it('the column is never NULL', async () => {
    for (const table of ['User', 'Invitation']) {
      const rows = await k.db.$queryRawUnsafe<{ def: string }[]>(
        `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
         WHERE conname = '${table}_branchIds_check'`,
      );
      expect(rows[0]?.def, table).toContain('IS NOT NULL');
    }
  });

  it('refuses foreign branches, foreign users, administrators and other roles', async () => {
    expect(code(await set('admin', ids.editor!, [br.foreign]))).toBe('branch_not_found');
    expect((await set('other', ids.editor!, [])).statusCode).toBe(404);
    expect(code(await set('admin', ids.admin!, [br.a]))).toBe('branches_not_allowed');
    expect((await set('editor', ids.editor!, [])).statusCode).toBe(403);
    expect((await set('viewer', ids.editor!, [])).statusCode).toBe(403);
    expect((await set('admin', ids.editor!, 'x')).statusCode).toBe(400);
    const user = await k.db.user.findUniqueOrThrow({ where: { id: ids.editor! } });
    expect(user.branchIds).toEqual([br.b]);
  });

  it('GET /api/branches is for administrators and lists only the own clinic', async () => {
    expect(idsOf(await call('admin', 'GET', '/api/branches'))).toEqual([br.a, br.b].sort());
    expect(idsOf(await call('other', 'GET', '/api/branches'))).toEqual([br.foreign]);
    expect((await call('editor', 'GET', '/api/branches')).statusCode).toBe(403);
  });

  it('create takes branches; promotion to administrator clears them', async () => {
    const base = { password: 'correct horse battery staple', name: '' };
    const bad = await call('admin', 'POST', '/api/users', {
      ...base,
      login: 'kk6-new-bad',
      role: 'admin',
      branchIds: [br.a],
    });
    expect(code(bad)).toBe('branches_not_allowed');
    const foreign = await call('admin', 'POST', '/api/users', {
      ...base,
      login: 'kk6-new-f',
      role: 'viewer',
      branchIds: [br.foreign],
    });
    expect(code(foreign)).toBe('branch_not_found');
    const made = await call('admin', 'POST', '/api/users', {
      ...base,
      login: 'kk6-new-ok',
      role: 'viewer',
      branchIds: [br.b],
    });
    expect(made.statusCode).toBe(201);
    const { id, branchIds } = made.json() as { id: string; branchIds: string[] };
    expect(branchIds).toEqual([br.b]);
    const up = await call('admin', 'PATCH', `/api/users/${id}`, { role: 'admin' });
    expect((up.json() as { branchIds: string[] }).branchIds).toEqual([]);
  });

  it('an invitation carries the branches to the accepted account', async () => {
    const invite = (role: string, branchIds: string[], email: string) =>
      call('admin', 'POST', '/api/invitations', { email, role, branchIds });
    expect(code(await invite('admin', [br.a], 'a@example.org'))).toBe('branches_not_allowed');
    expect(code(await invite('editor', [br.foreign], 'b@example.org'))).toBe('branch_not_found');
    const res = await invite('editor', [br.b], 'c@example.org');
    expect(res.statusCode).toBe(201);
    const issued = res.json() as { invitation: { branchIds: string[] }; devLink: string };
    expect(issued.invitation.branchIds).toEqual([br.b]);
    const token = new URLSearchParams(
      new URL(issued.devLink, 'https://x.example').hash.slice(1),
    ).get('token')!;
    const accept = await k.app.inject({
      method: 'POST',
      url: '/api/auth/invitations/accept',
      headers: { origin: ORIGIN },
      payload: { token, login: 'kk6-new-inv', password: 'correct horse battery staple' },
    });
    expect(accept.statusCode, accept.body).toBeLessThan(300);
    const user = await k.db.user.findUniqueOrThrow({ where: { login: 'kk6-new-inv' } });
    expect(user.branchIds).toEqual([br.b]);
  });
});

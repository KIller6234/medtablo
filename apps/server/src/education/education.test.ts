// Product `education` (ADR 0051): the cabinet API, the access rules, the branches, the import and the
// state a paired education screen gets.
import { EDU_LIMITS } from '@medtablo/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { purgeAuditLog } from '../../../../tests/support/purge-platform-audit.js';
import { seedEducationDemo } from './demo-seed.js';
import { invalidateEntitlements } from '../platform/entitlements/index.js';
import { errCode, makeKit, ORIGIN, type Kit } from '../screens/test-kit.js';

let k: Kit;
const E = '/api/education';
type Json = Record<string, unknown>;
const both = () => ({ organizationId: { in: [k.ids.org, k.ids.other] } });

async function grant(
  organizationId: string,
  status: 'active' | 'suspended' | 'closed' = 'active',
  startsAt = '2026-01-01T00:00:00Z',
) {
  await k.db.entitlement.deleteMany({ where: { organizationId, productCode: 'education' } });
  await k.db.entitlement.create({
    data: {
      organizationId,
      productCode: 'education',
      limits: { screens: 5, branches: 3, users: 5 },
      startsAt: new Date(startsAt),
      endsAt: new Date('2100-01-01T00:00:00Z'),
      status,
      createdBy: 'test',
    },
  });
  invalidateEntitlements(organizationId);
  k.app.changes.versions.bump(organizationId);
}
const json = <T = Json>(r: { json(): unknown }) => r.json() as T;
const group = async (name: string, who = 'admin') => {
  const r = await k.call('POST', `${E}/groups`, who, { name });
  expect(r.statusCode).toBe(201);
  return json<{ id: string }>(r).id;
};
const lesson = (groupId: string, over: Json = {}) => ({
  groupId,
  weekday: 3,
  lessonNumber: 1,
  subject: 'Математика',
  teacher: 'Іваненко',
  room: '12',
  ...over,
});
const HEAD = [
  'Група / клас',
  'День тижня',
  'Номер уроку',
  'Предмет',
  'Викладач',
  'Аудиторія',
  'Тиждень',
];

async function wipe() {
  k.app.changes.versions.bump(k.ids.org);
  await k.db.screen.deleteMany({ where: both() });
  await k.db.eduSubstitution.deleteMany({ where: both() });
  await k.db.eduLesson.deleteMany({ where: both() });
  await k.db.eduHoliday.deleteMany({ where: both() });
  await k.db.eduBell.deleteMany({ where: both() });
  await k.db.eduGroup.deleteMany({ where: both() });
  await k.db.eduSettings.deleteMany({ where: both() });
  await k.db.customField.deleteMany({ where: both() });
  await k.db.settings.deleteMany({ where: both() });
  await k.db.language.deleteMany({ where: both() });
}

beforeAll(async () => {
  k = await makeKit({
    prefix: 'edu',
    app: { importRateLimit: { max: 100_000, windowMs: 60_000 } },
  });
  await grant(k.ids.org);
  await grant(k.ids.other);
}, 600_000);
afterAll(async () => {
  await wipe();
  await k.db.branch.deleteMany({ where: both() });
  await k.db.entitlement.deleteMany({ where: both() });
  await purgeAuditLog(k.db, [k.ids.org, k.ids.other]);
  await k.close();
});
beforeEach(async () => {
  await wipe();
  await grant(k.ids.org);
});

describe('access to the product', () => {
  it('no access, closed: 403 for everything; suspended: read only; not started: works', async () => {
    await k.db.entitlement.deleteMany({
      where: { organizationId: k.ids.org, productCode: 'education' },
    });
    for (const [m, u] of [
      ['GET', '/overview'],
      ['POST', '/groups'],
    ] as const) {
      const r = await k.call(m, E + u, 'admin', m === 'POST' ? { name: 'x' } : undefined);
      expect(r.statusCode, u).toBe(403);
      expect(errCode(r)).toBe('product_not_available');
    }
    await grant(k.ids.org, 'closed');
    const closed = await k.call('GET', `${E}/overview`, 'admin');
    expect(errCode(closed)).toBe('access_closed');
    await grant(k.ids.org, 'suspended');
    expect((await k.call('GET', `${E}/overview`, 'admin')).statusCode).toBe(200);
    const w = await k.call('POST', `${E}/groups`, 'admin', { name: '1-А' });
    expect(w.statusCode).toBe(403);
    expect(errCode(w)).toBe('access_suspended');
    await grant(k.ids.org, 'active', '2099-01-01T00:00:00Z');
    expect((await k.call('POST', `${E}/groups`, 'admin', { name: '1-А' })).statusCode).toBe(201);
    await grant(k.ids.org);
  });

  it('roles: viewer reads and never writes, editor writes, anonymous gets 401', async () => {
    const id = await group('5-А');
    expect((await k.call('GET', `${E}/overview`)).statusCode).toBe(401);
    for (const who of ['admin', 'editor', 'viewer']) {
      expect((await k.call('GET', `${E}/lessons`, who)).statusCode, who).toBe(200);
    }
    const writes: [Parameters<Kit['call']>[0], string, unknown][] = [
      ['POST', '/groups', { name: 'x' }],
      ['PATCH', `/groups/${id}`, { name: 'y' }],
      ['DELETE', `/groups/${id}`, undefined],
      ['PUT', '/bells', { bells: [] }],
      ['POST', '/lessons', lesson(id)],
      ['POST', '/lessons/import', { matrix: [HEAD] }],
      ['POST', '/lessons/import/preview', { matrix: [HEAD] }],
      [
        'POST',
        '/substitutions',
        { groupId: id, date: '2026-12-23', lessonNumber: 1, cancelled: true },
      ],
      ['POST', '/holidays', { dateFrom: '2026-12-24', dateTo: '2026-12-25', title: 'К' }],
      ['PUT', '/settings', { swapParity: true }],
    ];
    for (const [m, u, b] of writes) {
      expect((await k.call(m, E + u, 'viewer', b)).statusCode, `${m} ${u}`).toBe(403);
      expect((await k.call(m, E + u)).statusCode, `${m} ${u} anonymous`).toBe(401);
    }
    expect((await k.call('POST', `${E}/groups`, 'editor', { name: 'ed' })).statusCode).toBe(201);
  });
});

describe('groups, bells, lessons', () => {
  it('a group: unique name, trimmed, patched, never a foreign one', async () => {
    const id = await group('  5-А ');
    expect(json<{ items: unknown[] }>(await k.call('GET', `${E}/lessons`, 'admin')).items).toEqual(
      [],
    );
    expect(errCode(await k.call('POST', `${E}/groups`, 'admin', { name: '5-А' }))).toBe(
      'group_exists',
    );
    expect((await k.call('PATCH', `${E}/groups/${id}`, 'admin', { name: '5-Б' })).statusCode).toBe(
      200,
    );
    // Another client cannot see, change or delete it, and cannot hang a lesson on it.
    expect((await k.call('PATCH', `${E}/groups/${id}`, 'other', { name: 'x' })).statusCode).toBe(
      404,
    );
    expect((await k.call('DELETE', `${E}/groups/${id}`, 'other')).statusCode).toBe(404);
    expect((await k.call('POST', `${E}/lessons`, 'other', lesson(id))).statusCode).toBe(404);
    const o = json<{ groups: unknown[] }>(await k.call('GET', `${E}/overview`, 'other'));
    expect(o.groups).toEqual([]);
    expect((await k.call('POST', `${E}/groups`, 'admin', { name: '', evil: 1 })).statusCode).toBe(
      400,
    );
    expect(
      (await k.call('POST', `${E}/groups`, 'admin', { name: 'x'.repeat(41) })).statusCode,
    ).toBe(400);
  });

  it('bells are replaced as a whole and checked', async () => {
    const bells = [
      { number: 1, startTime: '08:30', endTime: '09:15' },
      { number: 2, startTime: '09:25', endTime: '10:10' },
    ];
    expect((await k.call('PUT', `${E}/bells`, 'admin', { bells })).statusCode).toBe(200);
    expect(
      json<{ bells: unknown[] }>(await k.call('GET', `${E}/overview`, 'viewer')).bells,
    ).toEqual(bells);
    expect((await k.call('PUT', `${E}/bells`, 'admin', { bells: [bells[1]] })).statusCode).toBe(
      200,
    );
    expect(
      json<{ bells: unknown[] }>(await k.call('GET', `${E}/overview`, 'viewer')).bells,
    ).toHaveLength(1);
    for (const bad of [
      [{ number: 1, startTime: '09:00', endTime: '08:00' }],
      [bells[0], { number: 1, startTime: '11:00', endTime: '12:00' }],
      [{ number: 15, startTime: '08:00', endTime: '09:00' }],
    ]) {
      expect((await k.call('PUT', `${E}/bells`, 'admin', { bells: bad })).statusCode).toBe(400);
    }
  });

  it('lessons: create, patch, delete, long texts, bounds, own fields', async () => {
    const g = await group('7-А');
    const made = await k.call('POST', `${E}/lessons`, 'editor', lesson(g, { week: 'odd' }));
    expect(made.statusCode).toBe(201);
    const l = json<{ id: string; week: string; groupName: string }>(made);
    expect(l).toMatchObject({ week: 'odd', groupName: '7-А' });
    const upd = await k.call('PATCH', `${E}/lessons/${l.id}`, 'editor', {
      subject: 'Д'.repeat(80),
      room: '',
    });
    expect(upd.statusCode).toBe(200);
    expect(json<{ subject: string }>(upd).subject).toHaveLength(80);
    for (const bad of [
      { weekday: 9 },
      { lessonNumber: 0 },
      { subject: 'Д'.repeat(81) },
      { week: 'x' },
      { organizationId: 'y' },
    ]) {
      expect((await k.call('PATCH', `${E}/lessons/${l.id}`, 'editor', bad)).statusCode).toBe(400);
    }
    // The other client cannot touch it.
    expect(
      (await k.call('PATCH', `${E}/lessons/${l.id}`, 'other', { subject: 'x' })).statusCode,
    ).toBe(404);
    expect((await k.call('DELETE', `${E}/lessons/${l.id}`, 'other')).statusCode).toBe(404);
    expect((await k.call('DELETE', `${E}/lessons/${l.id}`, 'editor')).statusCode).toBe(204);
    expect((await k.call('DELETE', `${E}/lessons/${l.id}`, 'editor')).statusCode).toBe(404);

    await k.db.customField.create({
      data: {
        organizationId: k.ids.org,
        productCode: 'education',
        key: 'x_level',
        definition: {
          key: 'x_level',
          type: 'text',
          label: { uk: 'Рівень', en: 'Level' },
          maxLength: 5,
        },
      },
    });
    const ok = await k.call(
      'POST',
      `${E}/lessons`,
      'admin',
      lesson(g, { extra: { x_level: 'A1' } }),
    );
    expect(json<{ extra: Json }>(ok).extra).toEqual({ x_level: 'A1' });
    for (const extra of [{ x_level: 'too long value' }, { x_unknown: 'a' }, { notx: 'a' }]) {
      expect((await k.call('POST', `${E}/lessons`, 'admin', lesson(g, { extra }))).statusCode).toBe(
        400,
      );
    }
  });

  it('the lesson limit is enforced and deleting a group removes its lessons and unbinds screens', async () => {
    const g = await k.db.eduGroup.create({ data: { organizationId: k.ids.org, name: 'Big' } });
    await k.db.eduLesson.createMany({
      data: Array.from({ length: EDU_LIMITS.lessons }, () => ({
        organizationId: k.ids.org,
        groupId: g.id,
        weekday: 1,
        lessonNumber: 1,
        subject: 'x',
      })),
    });
    const r = await k.call('POST', `${E}/lessons`, 'admin', lesson(g.id));
    expect(r.statusCode).toBe(409);
    expect(errCode(r)).toBe('lesson_limit');
    const s = await k.pairScreen('Табло');
    expect(
      (
        await k.call('PATCH', `/api/screens/${s.id}`, 'admin', {
          template: 'education',
          eduGroupId: g.id,
        })
      ).statusCode,
    ).toBe(200);
    expect((await k.call('DELETE', `${E}/groups/${g.id}`, 'admin')).statusCode).toBe(204);
    expect(await k.db.eduLesson.count({ where: both() })).toBe(0);
    expect(
      await k.db.screen.findUnique({
        where: { id: s.id },
        select: { eduGroupId: true, template: true },
      }),
    ).toEqual({
      eduGroupId: null,
      template: 'education',
    });
  });
});

describe('substitutions, holidays, settings', () => {
  it('a substitution is an upsert by group, date and number; cancelled clears the texts', async () => {
    const g = await group('9-Б');
    const body = {
      groupId: g,
      date: '2026-12-23',
      lessonNumber: 2,
      subject: 'Хімія',
      teacher: 'П.',
      room: '32',
      note: 'Заміна',
    };
    expect((await k.call('POST', `${E}/substitutions`, 'admin', body)).statusCode).toBe(201);
    const again = await k.call('POST', `${E}/substitutions`, 'admin', { ...body, cancelled: true });
    expect(again.statusCode).toBe(200);
    expect(json(again)).toMatchObject({ cancelled: true, subject: '', teacher: '' });
    const list = json<{ items: { id: string; date: string }[] }>(
      await k.call('GET', `${E}/substitutions?from=2026-12-23`, 'viewer'),
    );
    expect(list.items).toHaveLength(1);
    expect(list.items[0]!.date).toBe('2026-12-23');
    expect(
      json<{ items: unknown[] }>(
        await k.call('GET', `${E}/substitutions?from=2026-12-24`, 'viewer'),
      ).items,
    ).toEqual([]);
    for (const bad of [
      { date: '2026-02-30' },
      { subject: '', cancelled: false },
      { lessonNumber: 20 },
    ]) {
      expect(
        (await k.call('POST', `${E}/substitutions`, 'admin', { ...body, ...bad })).statusCode,
      ).toBe(400);
    }
    expect(
      (await k.call('DELETE', `${E}/substitutions/${list.items[0]!.id}`, 'other')).statusCode,
    ).toBe(404);
    expect(
      (await k.call('DELETE', `${E}/substitutions/${list.items[0]!.id}`, 'admin')).statusCode,
    ).toBe(204);
  });

  it('holidays and the parity switch', async () => {
    const h = await k.call('POST', `${E}/holidays`, 'admin', {
      dateFrom: '2026-12-24',
      dateTo: '2026-12-25',
      title: 'Різдво',
    });
    expect(h.statusCode).toBe(201);
    for (const bad of [
      { dateFrom: '2026-12-26', dateTo: '2026-12-25', title: 'x' },
      { dateFrom: '2026-01-01', dateTo: '2028-01-01', title: 'x' },
    ]) {
      expect((await k.call('POST', `${E}/holidays`, 'admin', bad)).statusCode).toBe(400);
    }
    const id = json<{ id: string }>(h).id;
    expect((await k.call('DELETE', `${E}/holidays/${id}`, 'other')).statusCode).toBe(404);
    expect((await k.call('DELETE', `${E}/holidays/${id}`, 'admin')).statusCode).toBe(204);
    expect((await k.call('PUT', `${E}/settings`, 'admin', { swapParity: true })).statusCode).toBe(
      200,
    );
    expect(
      json<{ settings: Json }>(await k.call('GET', `${E}/overview`, 'viewer')).settings,
    ).toEqual({ swapParity: true, mode: 'school' });
    expect(
      json<{ settings: Json }>(await k.call('GET', `${E}/overview`, 'other')).settings,
    ).toEqual({ swapParity: false, mode: 'school' });
  });
});

describe('import from Excel', () => {
  const row = (g: string, d: unknown, n: unknown, s: string, extra: unknown[] = ['', '', '']) => [
    g,
    d,
    n,
    s,
    ...extra,
  ];
  // A replace is written against the number its preview showed (ADR 0056), as the cabinet does.
  const post = async (
    matrix: unknown,
    mode = 'replace',
    who = 'admin',
    path = '/lessons/import',
  ) => {
    const body: Json = { matrix, mode };
    if (mode === 'replace' && path === '/lessons/import') {
      const seen = await k.call('POST', `${E}/lessons/import/preview`, who, { matrix, mode });
      if (seen.statusCode === 200 && json<{ ok: boolean }>(seen).ok) {
        body.expectedRemoved = json<{ removed: number }>(seen).removed;
      }
    }
    return k.call('POST', E + path, who, body);
  };

  it('creates the groups and the lessons in one go, then a second run replaces them', async () => {
    const m = [
      HEAD,
      row('5-А', 'Понеділок', 1, 'Математика', ['Іваненко', '12', 'Чисельник']),
      row('5-А', 3, 2, 'Фізика'),
      row('5-Б', 'Середа', 1, 'Історія'),
    ];
    const pre = json<{ ok: boolean; newGroups: string[]; lessons: number }>(
      await post(m, 'replace', 'admin', '/lessons/import/preview'),
    );
    expect(pre).toMatchObject({ ok: true, lessons: 3 });
    expect(pre.newGroups.sort()).toEqual(['5-А', '5-Б']);
    expect(await k.db.eduLesson.count({ where: both() })).toBe(0);
    const done = await post(m);
    expect(done.statusCode).toBe(200);
    expect(await k.db.eduLesson.count({ where: both() })).toBe(3);
    const again = json<{ removed: number }>(await post([HEAD, row('5-А', 1, 1, 'Музика')]));
    expect(again.removed).toBe(2);
    expect(await k.db.eduLesson.count({ where: { ...both(), group: { name: '5-А' } } })).toBe(1);
    expect(await k.db.eduLesson.count({ where: { ...both(), group: { name: '5-Б' } } })).toBe(1);
    const add = json<{ removed: number }>(await post([HEAD, row('5-А', 2, 1, 'Хімія')], 'add'));
    expect(add.removed).toBe(0);
    expect(await k.db.eduLesson.count({ where: { ...both(), group: { name: '5-А' } } })).toBe(2);
  });

  it('a bad row is reported by number and field and nothing is written', async () => {
    const r = await post([
      HEAD,
      row('5-А', 1, 1, 'Добре'),
      row('5-А', 'Нікада', 1, 'Погано'),
      row('5-А', 1, 99, 'Теж'),
    ]);
    expect(r.statusCode).toBe(422);
    const body = json<{ ok: boolean; errors: { row: number; key: string }[] }>(r);
    expect(body.ok).toBe(false);
    expect(body.errors.map((e) => [e.row, e.key])).toEqual([
      [3, 'weekday'],
      [4, 'lesson'],
    ]);
    expect(await k.db.eduLesson.count({ where: both() })).toBe(0);
    expect(await k.db.eduGroup.count({ where: both() })).toBe(0);
  });

  it('empty, header-less, over the row limit and hostile files', async () => {
    expect(json<{ errors: { code: string }[] }>(await post([])).errors[0]!.code).toBe('empty_file');
    expect(json<{ errors: { code: string }[] }>(await post([['x', 'y']])).errors[0]!.code).toBe(
      'header_not_found',
    );
    expect(json<{ errors: { code: string }[] }>(await post([HEAD])).errors[0]!.code).toBe(
      'empty_file',
    );
    const many = (n: number) => [
      HEAD,
      ...Array.from({ length: n }, (_, i) => row('5-А', 1, 1, `Предмет ${i}`)),
    ];
    const big = await post(many(EDU_LIMITS.importRows + 1));
    expect(big.statusCode).toBe(422);
    expect(json<{ errors: { code: string }[] }>(big).errors[0]!.code).toBe('too_many_rows');
    expect((await post(many(10_001))).statusCode).toBe(400);
    expect(await k.db.eduLesson.count({ where: both() })).toBe(0);
    for (const bad of [
      { matrix: 'x' },
      { matrix: [[{}]] },
      { matrix: [], mode: 'wipe' },
      { matrix: [], extra: 1 },
    ]) {
      expect((await k.call('POST', `${E}/lessons/import`, 'admin', bad)).statusCode).toBe(400);
    }
  });

  it('exactly the row limit imports', async () => {
    const m = [
      HEAD,
      ...Array.from({ length: EDU_LIMITS.importRows }, (_, i) =>
        row('Мега', (i % 5) + 1, (i % 14) + 1, `П${i}`),
      ),
    ];
    const r = await post(m);
    expect(r.statusCode).toBe(200);
    expect(await k.db.eduLesson.count({ where: both() })).toBe(EDU_LIMITS.importRows);
  }, 60_000);

  it('a formula is stored as plain text, control characters are refused, exact duplicates are skipped', async () => {
    const r = json<{ duplicates: number; lessons: number }>(
      await post([
        HEAD,
        row('5-А', 1, 1, '=cmd|"/c calc"!A1'),
        row('5-А', 1, 1, '=cmd|"/c calc"!A1'),
      ]),
    );
    expect(r).toMatchObject({ duplicates: 1, lessons: 1 });
    expect((await k.db.eduLesson.findFirstOrThrow({ where: both() })).subject).toBe(
      '=cmd|"/c calc"!A1',
    );
    expect((await post([HEAD, row('5-А', 1, 2, 'a\u0000b')])).statusCode).toBe(422);
  });

  it('own fields are columns of the file and are validated', async () => {
    await k.db.customField.create({
      data: {
        organizationId: k.ids.org,
        productCode: 'education',
        key: 'x_note',
        definition: {
          key: 'x_note',
          type: 'text',
          label: { uk: 'Примітка', en: 'Note' },
          maxLength: 5,
        },
      },
    });
    const ok = await post([
      [...HEAD, 'Примітка'],
      [...row('5-А', 1, 1, 'М'), 'ok'],
    ]);
    expect(ok.statusCode).toBe(200);
    expect((await k.db.eduLesson.findFirstOrThrow({ where: both() })).extra).toEqual({
      x_note: 'ok',
    });
    expect(
      (
        await post([
          [...HEAD, 'Примітка'],
          [...row('5-А', 1, 2, 'М'), 'far too long'],
        ])
      ).statusCode,
    ).toBe(422);
  });

  it('a name of a group of another client is not touched and a group name cannot cross branches', async () => {
    await k.db.eduGroup.create({ data: { organizationId: k.ids.other, name: 'Чужа' } });
    const r = await post([HEAD, row('Чужа', 1, 1, 'М')]);
    expect(r.statusCode).toBe(200);
    expect(await k.db.eduGroup.count({ where: { organizationId: k.ids.org, name: 'Чужа' } })).toBe(
      1,
    );
    expect(await k.db.eduLesson.count({ where: { organizationId: k.ids.other } })).toBe(0);
    await k.db.eduGroup.deleteMany({ where: { organizationId: k.ids.other } });
  });

  it('the journal holds counts, never the texts', async () => {
    await post([HEAD, row('Секретна', 1, 1, 'Таємний предмет')]);
    const rows = await k.db.auditLog.findMany({
      where: { organizationId: k.ids.org, entity: 'edu-import' },
    });
    expect(rows.length).toBeGreaterThan(0);
    const text = JSON.stringify(rows.map((r) => r.details));
    expect(text).not.toContain('Таємний');
    expect(text).not.toContain('Секретна');
  });
});

describe('branches', () => {
  it('a limited account sees and writes only its branch; the header cannot widen it', async () => {
    const [b1, b2] = await Promise.all(
      ['Корпус 1', 'Корпус 2'].map((name) =>
        k.db.branch.create({ data: { organizationId: k.ids.org, name } }),
      ),
    );
    const hdr = (cookie: string, branch?: string) => ({
      origin: ORIGIN,
      cookie,
      ...(branch ? { 'x-branch-id': branch } : {}),
    });
    const adminCookie = await k.login('admin');
    const asAdmin = (method: 'GET' | 'POST', url: string, branch: string, payload?: object) =>
      k.app.inject({
        method,
        url: E + url,
        headers: hdr(adminCookie, branch),
        ...(payload ? { payload } : {}),
      });
    expect((await asAdmin('POST', '/groups', b1!.id, { name: 'К1-А' })).statusCode).toBe(201);
    expect((await asAdmin('POST', '/groups', b2!.id, { name: 'К2-А' })).statusCode).toBe(201);
    const names = async (branch: string) =>
      json<{ groups: { name: string }[] }>(await asAdmin('GET', '/overview', branch)).groups.map(
        (g) => g.name,
      );
    expect(await names(b1!.id)).toEqual(['К1-А']);
    expect(await names(b2!.id)).toEqual(['К2-А']);

    await k.db.user.updateMany({ where: { login: 'edu-editor' }, data: { branchIds: [b1!.id] } });
    const edCookie = await k.login('editor');
    const asEd = (method: 'GET' | 'POST', url: string, branch?: string, payload?: object) =>
      k.app.inject({
        method,
        url: E + url,
        headers: hdr(edCookie, branch),
        ...(payload ? { payload } : {}),
      });
    expect(
      json<{ groups: { name: string }[] }>(await asEd('GET', '/overview')).groups.map(
        (g) => g.name,
      ),
    ).toEqual(['К1-А']);
    const foreign = await asEd('GET', '/overview', b2!.id);
    expect(foreign.statusCode).toBe(400);
    expect((await asEd('POST', '/groups', b2!.id, { name: 'Злам' })).statusCode).toBe(400);
    expect((await asEd('POST', '/groups', b1!.id, { name: 'К1-Б' })).statusCode).toBe(201);
    // A group of the other branch cannot get a lesson through the first one.
    const g2 = await k.db.eduGroup.findFirstOrThrow({ where: { name: 'К2-А' } });
    const l = await asEd('POST', '/lessons', b1!.id, lesson(g2.id));
    expect(l.statusCode).toBe(404);
    await k.db.user.updateMany({ where: { login: 'edu-editor' }, data: { branchIds: [] } });
    await k.login('editor');
    await k.db.eduGroup.deleteMany({ where: both() });
  });
});

describe('the state of an education screen', () => {
  async function bound(name: string, patch: Json) {
    const s = await k.pairScreen(name);
    const r = await k.call('PATCH', `/api/screens/${s.id}`, 'admin', patch);
    expect(r.statusCode).toBe(200);
    return s;
  }
  type State = {
    doctors: unknown[];
    edu?: {
      own: number | null;
      groups: { name: string }[];
      lessons: { s: string; g: number }[];
      bells: unknown[];
      holidays: unknown[];
      subs: unknown[];
      swap?: true;
    };
  };
  const state = async (token: string) =>
    json<State>(await k.player('GET', '/api/player/state', { token }));

  async function seedSchool() {
    const a = await group('5-А');
    const b = await group('5-Б');
    await k.call('POST', `${E}/lessons`, 'admin', lesson(a, { subject: 'Математика А' }));
    await k.call('POST', `${E}/lessons`, 'admin', lesson(b, { subject: 'Історія Б' }));
    await k.call('PUT', `${E}/bells`, 'admin', {
      bells: [{ number: 1, startTime: '08:30', endTime: '09:15' }],
    });
    return { a, b };
  }

  it('a group screen gets its group alone, an all-groups screen gets every group, a medical screen gets none', async () => {
    const { a } = await seedSchool();
    const one = await bound('Клас', { template: 'education', eduGroupId: a });
    const all = await bound('Усі', { template: 'education' });
    const med = await k.pairScreen('Лікарня');
    const s1 = await state(one.token);
    expect(s1.doctors).toEqual([]);
    expect(s1.edu).toMatchObject({
      own: 0,
      groups: [{ name: '5-А' }],
      bells: [{ n: 1, from: '08:30', to: '09:15' }],
    });
    expect(s1.edu!.lessons.map((l) => l.s)).toEqual(['Математика А']);
    const s2 = await state(all.token);
    expect(s2.edu!.own).toBeNull();
    expect(s2.edu!.groups.map((g) => g.name)).toEqual(['5-А', '5-Б']);
    expect(s2.edu!.lessons).toHaveLength(2);
    expect((await state(med.token)).edu).toBeUndefined();
  });

  it('an admin change reaches the next read at once; a foreign group cannot be bound', async () => {
    const { a } = await seedSchool();
    const s = await bound('Клас', { template: 'education', eduGroupId: a });
    expect((await state(s.token)).edu!.lessons).toHaveLength(1);
    await k.call(
      'POST',
      `${E}/lessons`,
      'admin',
      lesson(a, { lessonNumber: 2, subject: 'Фізика' }),
    );
    expect((await state(s.token)).edu!.lessons).toHaveLength(2);
    await k.call('PUT', `${E}/settings`, 'admin', { swapParity: true });
    expect((await state(s.token)).edu!.swap).toBe(true);
    const other = await k.db.eduGroup.create({
      data: { organizationId: k.ids.other, name: 'Чужа' },
    });
    const r = await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { eduGroupId: other.id });
    expect(r.statusCode).toBe(404);
    expect(errCode(r)).toBe('group_not_found');
    const medical = await k.call('PATCH', `/api/screens/${s.id}`, 'admin', {
      template: 'medical',
      eduGroupId: a,
    });
    expect(medical.statusCode).toBe(400);
    const back = await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { template: 'medical' });
    expect(json<{ template?: string }>(back).template).toBeUndefined();
    expect((await state(s.token)).edu).toBeUndefined();
    await k.db.eduGroup.deleteMany({ where: { organizationId: k.ids.other } });
  });

  it('no access or a closed access: no timetable; a suspended access keeps the last one', async () => {
    const { a } = await seedSchool();
    const s = await bound('Клас', { template: 'education', eduGroupId: a });
    await grant(k.ids.org, 'suspended');
    expect((await state(s.token)).edu).toBeDefined();
    await grant(k.ids.org, 'closed');
    const closed = json<State & { closed?: true; alert?: { level: string } }>(
      await k.player('GET', '/api/player/state', { token: s.token }),
    );
    // The access of the screen's own product ended (ADR 0021, 0056): "access ended", no timetable at all.
    expect(closed.closed).toBe(true);
    expect(closed.edu).toBeUndefined();
    await k.db.entitlement.deleteMany({
      where: { organizationId: k.ids.org, productCode: 'education' },
    });
    invalidateEntitlements(k.ids.org);
    k.app.changes.versions.bump(k.ids.org);
    expect((await state(s.token)).edu).toBeNull();
    await grant(k.ids.org);
  });

  it('substitutions and holidays travel in a window around the server day', async () => {
    const { a } = await seedSchool();
    const s = await bound('Клас', { template: 'education', eduGroupId: a });
    const day = (n: number) => new Date(k.clock.now() + n * 86_400_000).toISOString().slice(0, 10);
    for (const [n, off] of [
      [1, 0],
      [2, 5],
      [3, -10],
      [4, 200],
    ] as const) {
      await k.db.eduSubstitution.create({
        data: {
          organizationId: k.ids.org,
          groupId: a,
          date: new Date(`${day(off)}T00:00:00Z`),
          lessonNumber: n,
          cancelled: true,
        },
      });
    }
    await k.db.eduHoliday.createMany({
      data: [
        {
          organizationId: k.ids.org,
          dateFrom: new Date(`${day(-30)}T00:00:00Z`),
          dateTo: new Date(`${day(-20)}T00:00:00Z`),
          title: 'Старе',
        },
        {
          organizationId: k.ids.org,
          dateFrom: new Date(`${day(1)}T00:00:00Z`),
          dateTo: new Date(`${day(2)}T00:00:00Z`),
          title: 'Нове',
        },
      ],
    });
    k.app.changes.versions.bump(k.ids.org);
    const e = (await state(s.token)).edu!;
    expect(e.subs.map((x) => (x as { n: number }).n)).toEqual([1, 2]);
    expect(e.holidays.map((h) => (h as { title: string }).title)).toEqual(['Нове']);
  });

  it('translations travel only for the rotation languages', async () => {
    const { a } = await seedSchool();
    await k.db.eduLesson.updateMany({
      where: { groupId: a },
      data: {
        translations: { en: { subject: 'Maths', teacher: 'Ivanenko' }, de: { subject: 'Mathe' } },
      },
    });
    await k.db.language
      .create({
        data: {
          organizationId: k.ids.org,
          code: 'en',
          name: 'English',
          strings: {},
          enabled: true,
        },
      })
      .catch(() => undefined);
    await k.db.settings.upsert({
      where: { organizationId: k.ids.org },
      create: {
        organizationId: k.ids.org,
        langRotation: { langs: ['uk', 'en'], seconds: 15 },
        alerts: {},
        queue: {},
      },
      update: { langRotation: { langs: ['uk', 'en'], seconds: 15 } },
    });
    const s = await bound('Клас', { template: 'education', eduGroupId: a });
    k.app.changes.versions.bump(k.ids.org);
    const l = (await state(s.token)).edu!.lessons[0] as { tr?: Json };
    expect(l.tr).toEqual({ en: { subject: 'Maths', teacher: 'Ivanenko' } });
    await k.db.settings.deleteMany({ where: { organizationId: k.ids.org } });
    await k.db.language.deleteMany({ where: { organizationId: k.ids.org } });
  });
});

describe('the tab flag of /api/access', () => {
  it('is set only while the clinic has an open access to the product', async () => {
    const flag = async () =>
      json<{ education?: boolean }>(await k.call('GET', '/api/access', 'viewer')).education;
    expect(await flag()).toBe(true);
    await grant(k.ids.org, 'closed');
    expect(await flag()).toBeUndefined();
    await k.db.entitlement.deleteMany({
      where: { organizationId: k.ids.org, productCode: 'education' },
    });
    invalidateEntitlements(k.ids.org);
    expect(await flag()).toBeUndefined();
  });
});

describe('demo school seed', () => {
  it('fills an organization once, gives it the access and shows up in the cabinet', async () => {
    await k.db.entitlement.deleteMany({
      where: { organizationId: k.ids.org, productCode: 'education' },
    });
    invalidateEntitlements(k.ids.org);
    const first = await seedEducationDemo(k.db, k.ids.org);
    expect(first.seeded).toBe(true);
    const again = await seedEducationDemo(k.db, k.ids.org);
    expect(again).toEqual({ seeded: false, entitled: false, groups: 0, lessons: 0 });
    expect(await k.db.eduGroup.count({ where: { organizationId: k.ids.org } })).toBe(first.groups);
    expect(await k.db.eduLesson.count({ where: { organizationId: k.ids.org } })).toBe(
      first.lessons,
    );
    expect(await k.db.eduGroup.count({ where: { organizationId: k.ids.other } })).toBe(0);
    const r = await k.call('GET', `${E}/overview`, 'viewer');
    expect(r.statusCode).toBe(200);
    expect(json<{ groups: unknown[]; bells: unknown[] }>(r).groups).toHaveLength(first.groups);
  });

  it('refuses an unknown organization', async () => {
    await expect(seedEducationDemo(k.db, 'no-such-org')).rejects.toThrow('Organization not found');
  });
});

describe('placement by branch and access of an education screen', () => {
  const mkBranches = () =>
    Promise.all(
      ['Корпус 1', 'Корпус 2'].map(async (name, i) => {
        // The oldest branch is the first one (ADR 0030): make the order explicit.
        return k.db.branch.create({
          data: {
            organizationId: k.ids.org,
            name,
            createdAt: new Date(Date.UTC(2026, 0, 1 + i)),
          },
        });
      }),
    );
  const bind = async (name: string, patch: Json) => {
    const s = await k.pairScreen(name);
    expect((await k.call('PATCH', `/api/screens/${s.id}`, 'admin', patch)).statusCode).toBe(200);
    return s;
  };
  const stateOf = async (token: string) =>
    json<{
      edu?: { groups: { name: string }[]; bells: { n: number }[]; lessons: { s: string }[] };
    }>(await k.player('GET', '/api/player/state', { token }));

  afterEach(async () => {
    await k.db.screen.deleteMany({ where: both() });
    await k.db.eduLesson.deleteMany({ where: both() });
    await k.db.eduBell.deleteMany({ where: both() });
    await k.db.eduGroup.deleteMany({ where: both() });
    await k.db.floor.deleteMany({ where: both() });
    await k.db.branch.deleteMany({ where: both() });
  });

  it('a screen without a branch shows the FIRST branch only, a group screen follows its group', async () => {
    const [b1, b2] = await mkBranches();
    const g1 = await k.db.eduGroup.create({
      data: { organizationId: k.ids.org, branchId: b1!.id, name: 'К1' },
    });
    const g1b = await k.db.eduGroup.create({
      data: { organizationId: k.ids.org, name: 'К1-без-філії' },
    });
    const g2 = await k.db.eduGroup.create({
      data: { organizationId: k.ids.org, branchId: b2!.id, name: 'К2' },
    });
    await k.db.eduBell.createMany({
      data: [
        {
          organizationId: k.ids.org,
          branchId: b1!.id,
          number: 1,
          startTime: '08:00',
          endTime: '08:45',
        },
        {
          organizationId: k.ids.org,
          branchId: b2!.id,
          number: 2,
          startTime: '09:00',
          endTime: '09:45',
        },
      ],
    });
    await k.db.eduLesson.createMany({
      data: [
        {
          organizationId: k.ids.org,
          branchId: b1!.id,
          groupId: g1.id,
          weekday: 1,
          lessonNumber: 1,
          subject: 'Перша',
        },
        {
          organizationId: k.ids.org,
          branchId: b2!.id,
          groupId: g2.id,
          weekday: 1,
          lessonNumber: 2,
          subject: 'Друга',
        },
      ],
    });
    const all = await bind('Усі', { template: 'education' });
    const s1 = await stateOf(all.token);
    expect(s1.edu!.groups.map((g) => g.name).sort()).toEqual(['К1', 'К1-без-філії']);
    expect(s1.edu!.bells.map((b) => b.n)).toEqual([1]);
    expect(s1.edu!.lessons.map((l) => l.s)).toEqual(['Перша']);
    const second = await bind('Клас 2', { template: 'education', eduGroupId: g2.id });
    const s2 = await stateOf(second.token);
    expect(s2.edu!.groups.map((g) => g.name)).toEqual(['К2']);
    expect(s2.edu!.bells.map((b) => b.n)).toEqual([2]);
    expect(g1b.id).toBeTruthy();
  });

  it('an access limited to other branches or one that has not started gives the board no timetable', async () => {
    const [b1, b2] = await mkBranches();
    await k.db.eduGroup.create({
      data: { organizationId: k.ids.org, branchId: b1!.id, name: 'К1' },
    });
    const s = await bind('Усі', { template: 'education' });
    expect((await stateOf(s.token)).edu).toBeDefined();
    await k.db.entitlement.updateMany({
      where: { organizationId: k.ids.org, productCode: 'education' },
      data: { branchIds: [b2!.id] },
    });
    invalidateEntitlements(k.ids.org);
    k.app.changes.versions.bump(k.ids.org);
    expect((await stateOf(s.token)).edu).toBeNull();
    // A returning client: an earlier closed access and a new one that starts later.
    await grant(k.ids.org);
    await k.db.entitlement.updateMany({
      where: { organizationId: k.ids.org, productCode: 'education' },
      data: { status: 'closed', endsAt: new Date('2026-06-01T00:00:00Z') },
    });
    await k.db.entitlement.create({
      data: {
        organizationId: k.ids.org,
        productCode: 'education',
        limits: { screens: 5, branches: 3, users: 5 },
        startsAt: new Date('2099-01-01T00:00:00Z'),
        endsAt: new Date('2100-01-01T00:00:00Z'),
        status: 'active',
        createdBy: 'test',
      },
    });
    invalidateEntitlements(k.ids.org);
    k.app.changes.versions.bump(k.ids.org);
    expect((await stateOf(s.token)).edu).toBeNull();
    const write = await k.call('POST', `${E}/groups`, 'admin', { name: 'Нова' });
    expect(write.statusCode).toBe(403);
    expect(errCode(write)).toBe('access_not_started');
    expect((await k.call('GET', `${E}/overview`, 'admin')).statusCode).toBe(200);
  });

  it('binding a screen to the education board needs the access', async () => {
    const s = await k.pairScreen('Без доступу');
    await k.db.entitlement.deleteMany({
      where: { organizationId: k.ids.org, productCode: 'education' },
    });
    invalidateEntitlements(k.ids.org);
    const r = await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { template: 'education' });
    expect(r.statusCode).toBe(403);
    expect(errCode(r)).toBe('product_not_available');
    expect(
      (await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { name: 'Нова назва' })).statusCode,
    ).toBe(200);
  });

  it('a limited account binds only a group of its branches and never "all groups"', async () => {
    const [b1, b2] = await mkBranches();
    const mine = await k.db.eduGroup.create({
      data: { organizationId: k.ids.org, branchId: b1!.id, name: 'Моя' },
    });
    const foreign = await k.db.eduGroup.create({
      data: { organizationId: k.ids.org, branchId: b2!.id, name: 'Чужа' },
    });
    const floor = await k.db.floor.create({
      data: { organizationId: k.ids.org, branchId: b1!.id, number: 7, name: '7', shelter: '' },
    });
    const s = await k.pairScreen('Обмежений', floor.id);
    await k.db.user.updateMany({ where: { login: 'edu-editor' }, data: { branchIds: [b1!.id] } });
    try {
      const patch = (body: Json) => k.call('PATCH', `/api/screens/${s.id}`, 'editor', body);
      const all = await patch({ template: 'education' });
      expect(all.statusCode).toBe(403);
      expect(errCode(all)).toBe('branch_forbidden');
      const other = await patch({ template: 'education', eduGroupId: foreign.id });
      expect(other.statusCode).toBe(404);
      expect(errCode(other)).toBe('group_not_found');
      expect((await patch({ template: 'education', eduGroupId: mine.id })).statusCode).toBe(200);
    } finally {
      await k.db.user.updateMany({ where: { login: 'edu-editor' }, data: { branchIds: [] } });
      await k.login('editor');
    }
  });
});

describe('review fixes', () => {
  it('the parity setting is refused to an account limited to branches', async () => {
    const b = await k.db.branch.create({ data: { organizationId: k.ids.org, name: 'Корпус' } });
    await k.db.user.updateMany({ where: { login: 'edu-editor' }, data: { branchIds: [b.id] } });
    try {
      const r = await k.call('PUT', `${E}/settings`, 'editor', { swapParity: true });
      expect(r.statusCode).toBe(403);
      expect(errCode(r)).toBe('branch_forbidden');
    } finally {
      await k.db.user.updateMany({ where: { login: 'edu-editor' }, data: { branchIds: [] } });
      await k.login('editor');
      await k.db.branch.deleteMany({ where: { id: b.id } });
    }
  });

  it('a group name that differs only in case is the same group', async () => {
    await group('5-А');
    const r = await k.call('POST', `${E}/groups`, 'admin', { name: '5-а' });
    expect(r.statusCode).toBe(409);
    const other = await group('5-Б');
    const rename = await k.call('PATCH', `${E}/groups/${other}`, 'admin', { name: '5-а' });
    expect(rename.statusCode).toBe(409);
  });

  it('the demo seed leaves the accesses of a clinic that already has some alone', async () => {
    await k.db.eduGroup.deleteMany({ where: both() });
    const before = await k.db.entitlement.count({ where: { organizationId: k.ids.org } });
    expect(before).toBeGreaterThan(0);
    const r = await seedEducationDemo(k.db, k.ids.org);
    expect(r.entitled).toBe(false);
    expect(await k.db.entitlement.count({ where: { organizationId: k.ids.org } })).toBe(before);
  });

  it('a cut list says so', async () => {
    const g = await group('5-А');
    const r = json<{ items: unknown[]; truncated: boolean }>(
      await k.call('GET', `${E}/lessons?groupId=${g}`, 'admin'),
    );
    expect(r.truncated).toBe(false);
    const s = json<{ truncated: boolean }>(
      await k.call('GET', `${E}/substitutions?from=2026-01-01`, 'admin'),
    );
    expect(s.truncated).toBe(false);
  });
});

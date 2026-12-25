// Product `education`, the university mode and the audit leftovers (ADR 0056): the kind of institution, a pair of
// several bells, the all-corpuses screen, the import with the span and the corpus, the error codes and the
// parity setting under a branch tariff.
import { EDU_LIMITS, playerEduSchema } from '@medtablo/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { purgeAuditLog } from '../../../../tests/support/purge-platform-audit.js';
import { invalidateEntitlements } from '../platform/entitlements/index.js';
import { errCode, makeKit, type Kit } from '../screens/test-kit.js';
import { assertDemoTargetEmpty, DemoTargetRefusal, seedEducationDemo } from './demo-seed.js';

let k: Kit;
const E = '/api/education';
type Json = Record<string, unknown>;
const both = () => ({ organizationId: { in: [k.ids.org, k.ids.other] } });
const json = <T = Json>(r: { json(): unknown }) => r.json() as T;

async function grant(branchIds: string[] = [], status: 'active' | 'closed' = 'active') {
  await k.db.entitlement.deleteMany({
    where: { organizationId: k.ids.org, productCode: 'education' },
  });
  await k.db.entitlement.create({
    data: {
      organizationId: k.ids.org,
      productCode: 'education',
      limits: { screens: 5, branches: 3, users: 5 },
      startsAt: new Date('2026-01-01T00:00:00Z'),
      endsAt: new Date('2100-01-01T00:00:00Z'),
      status,
      branchIds,
      createdBy: 'test',
    },
  });
  invalidateEntitlements(k.ids.org);
  k.app.changes.versions.bump(k.ids.org);
}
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
  await k.db.floor.deleteMany({ where: both() });
  await k.db.branch.deleteMany({ where: both() });
  await k.db.settings.deleteMany({ where: both() });
  await k.db.language.deleteMany({ where: both() });
}
const setMode = (mode: 'school' | 'higher') =>
  k.call('PUT', `${E}/settings`, 'admin', { mode, confirmMode: true });
const group = async (name: string, who = 'admin') => {
  const r = await k.call('POST', `${E}/groups`, who, { name });
  expect(r.statusCode).toBe(201);
  return json<{ id: string }>(r).id;
};
const lesson = (groupId: string, over: Json = {}) => ({
  groupId,
  weekday: 3,
  lessonNumber: 1,
  subject: 'Алгебра',
  teacher: 'Мельник',
  room: '101',
  ...over,
});
const addLesson = (groupId: string, over: Json = {}, who = 'admin') =>
  k.call('POST', `${E}/lessons`, who, lesson(groupId, over));

beforeAll(async () => {
  k = await makeKit({
    prefix: 'edh',
    app: { importRateLimit: { max: 100_000, windowMs: 60_000 } },
  });
  // Another client with its own access: its rows must stay out of reach (404), not "no access" (403).
  await k.db.entitlement.create({
    data: {
      organizationId: k.ids.other,
      productCode: 'education',
      limits: { screens: 5, branches: 3, users: 5 },
      startsAt: new Date('2026-01-01T00:00:00Z'),
      endsAt: new Date('2100-01-01T00:00:00Z'),
      status: 'active',
      createdBy: 'test',
    },
  });
  invalidateEntitlements(k.ids.other);
}, 600_000);
afterAll(async () => {
  await wipe();
  await k.db.entitlement.deleteMany({ where: both() });
  await purgeAuditLog(k.db, [k.ids.org, k.ids.other]);
  await k.close();
});
beforeEach(async () => {
  await wipe();
  await grant();
});

describe('the kind of institution', () => {
  it('is changed by the owner of the clinic like by an administrator', async () => {
    await k.db.user.updateMany({ where: { login: 'edh-admin2' }, data: { role: 'owner' } });
    await k.login('admin2');
    const up = await k.call('PUT', `${E}/settings`, 'admin2', {
      mode: 'higher',
      confirmMode: true,
    });
    expect(up.statusCode).toBe(200);
    const down = await k.call('PUT', `${E}/settings`, 'admin2', {
      mode: 'school',
      confirmMode: true,
    });
    expect(down.statusCode).toBe(200);
    await k.db.user.updateMany({ where: { login: 'edh-admin2' }, data: { role: 'admin' } });
    await k.login('admin2');
  });

  it('is a school by default and the overview says so', async () => {
    const o = json<{ settings: { mode: string; swapParity: boolean } }>(
      await k.call('GET', `${E}/overview`, 'admin'),
    );
    expect(o.settings).toEqual({ swapParity: false, mode: 'school' });
  });

  it('changing it needs the confirmation, an administrator, and keeps every row', async () => {
    const g = await group('КН-11');
    await addLesson(g, { span: 2 });
    const bare = await k.call('PUT', `${E}/settings`, 'admin', { mode: 'higher' });
    expect(bare.statusCode).toBe(400);
    expect(errCode(bare)).toBe('confirm_required');
    const editor = await k.call('PUT', `${E}/settings`, 'editor', {
      mode: 'higher',
      confirmMode: true,
    });
    expect(editor.statusCode).toBe(403);
    expect(errCode(editor)).toBe('forbidden');
    expect((await k.call('PUT', `${E}/settings`, 'viewer', { swapParity: true })).statusCode).toBe(
      403,
    );
    expect(json(await setMode('higher')).mode).toBe('higher');
    expect((await k.db.eduSettings.findFirstOrThrow({ where: both() })).mode).toBe('higher');
    // And back: nothing is lost, and the same value needs no confirmation.
    expect((await k.call('PUT', `${E}/settings`, 'admin', { mode: 'higher' })).statusCode).toBe(
      200,
    );
    expect(json(await setMode('school')).mode).toBe('school');
    expect(await k.db.eduLesson.count({ where: { ...both(), span: 2 } })).toBe(1);
    // The journal names the setting, never a text.
    const logged = await k.db.auditLog.findFirst({
      where: { organizationId: k.ids.org, entity: 'edu-settings' },
      orderBy: { createdAt: 'desc' },
    });
    expect(JSON.stringify(logged?.details)).toContain('school');
  });

  it('a change of the parity alone keeps the mode; an unknown mode is a 400', async () => {
    await setMode('higher');
    const r = await k.call('PUT', `${E}/settings`, 'admin', { swapParity: true });
    expect(json(r)).toMatchObject({ swapParity: true, mode: 'higher' });
    expect(
      (await k.call('PUT', `${E}/settings`, 'admin', { mode: 'college', confirmMode: true }))
        .statusCode,
    ).toBe(400);
    expect((await k.call('PUT', `${E}/settings`, 'admin', {})).statusCode).toBe(400);
  });

  it('is refused for an admin whose tariff covers only some branches (parity and mode)', async () => {
    const b1 = await k.db.branch.create({
      data: { organizationId: k.ids.org, name: 'К1', createdAt: new Date('2026-01-01') },
    });
    await k.db.branch.create({
      data: { organizationId: k.ids.org, name: 'К2', createdAt: new Date('2026-01-02') },
    });
    await grant([b1.id]);
    for (const body of [{ swapParity: true }, { mode: 'higher', confirmMode: true }]) {
      const r = await k.call('PUT', `${E}/settings`, 'admin', body);
      expect(r.statusCode).toBe(403);
      expect(errCode(r)).toBe('branch_forbidden');
    }
    // A tariff that names every branch is not a limit.
    const all = await k.db.branch.findMany({ where: both(), select: { id: true } });
    await grant(all.map((b) => b.id));
    expect((await k.call('PUT', `${E}/settings`, 'admin', { swapParity: true })).statusCode).toBe(
      200,
    );
  });
});

describe('a pair of several bells', () => {
  it('is stored with its span; a school lesson has span 1', async () => {
    const g = await group('КН-11');
    const plain = json<{ span: number }>(await addLesson(g));
    expect(plain.span).toBe(1);
    const pair = json<{ span: number; id: string }>(
      await addLesson(g, { lessonNumber: 3, span: 2 }),
    );
    expect(pair.span).toBe(2);
    const list = json<{ items: { span: number }[] }>(await k.call('GET', `${E}/lessons`, 'admin'));
    expect(list.items.map((l) => l.span)).toEqual([1, 2]);
  });

  it('refuses a span out of 1..4 and a pair past the last bell (400)', async () => {
    const g = await group('КН-11');
    for (const over of [{ span: 0 }, { span: 5 }, { span: 1.5 }, { lessonNumber: 14, span: 2 }]) {
      expect((await addLesson(g, over)).statusCode, JSON.stringify(over)).toBe(400);
    }
    expect((await addLesson(g, { lessonNumber: 13, span: 2 })).statusCode).toBe(201);
    const l = json<{ id: string }>(await addLesson(g, { weekday: 4 }));
    const patch = (body: Json) => k.call('PATCH', `${E}/lessons/${l.id}`, 'admin', body);
    expect((await patch({ lessonNumber: 14, span: 2 })).statusCode).toBe(400);
    // The span alone, on a lesson that already stands on bell 1 and then moved to 14.
    expect((await patch({ lessonNumber: 14 })).statusCode).toBe(200);
    const late = await patch({ span: 2 });
    expect(late.statusCode).toBe(400);
  });

  it('a partial overlap of the same group and day is 409 lesson_overlap, same bells are subgroups', async () => {
    const g = await group('КН-11');
    expect((await addLesson(g, { lessonNumber: 1, span: 2 })).statusCode).toBe(201);
    const cut = await addLesson(g, { lessonNumber: 2 });
    expect(cut.statusCode).toBe(409);
    expect(errCode(cut)).toBe('lesson_overlap');
    expect((await addLesson(g, { lessonNumber: 2, span: 2 })).statusCode).toBe(409);
    // The same bells (a subgroup), the next pair, another day and another group are fine.
    expect((await addLesson(g, { lessonNumber: 1, span: 2, subject: 'Підгрупа' })).statusCode).toBe(
      201,
    );
    expect((await addLesson(g, { lessonNumber: 3, span: 2 })).statusCode).toBe(201);
    expect((await addLesson(g, { lessonNumber: 2, weekday: 4 })).statusCode).toBe(201);
    const other = await group('КН-21');
    expect((await addLesson(other, { lessonNumber: 2 })).statusCode).toBe(201);
  });

  it('the numerator and the denominator never meet; "every week" meets both', async () => {
    const g = await group('КН-11');
    expect((await addLesson(g, { span: 2, week: 'odd' })).statusCode).toBe(201);
    expect((await addLesson(g, { lessonNumber: 2, week: 'even' })).statusCode).toBe(201);
    expect((await addLesson(g, { lessonNumber: 2, week: 'all' })).statusCode).toBe(409);
  });

  it('a patch that makes an overlap is refused and changes nothing', async () => {
    const g = await group('КН-11');
    await addLesson(g, { lessonNumber: 1, span: 2 });
    const l = json<{ id: string }>(await addLesson(g, { lessonNumber: 5 }));
    const r = await k.call('PATCH', `${E}/lessons/${l.id}`, 'admin', { lessonNumber: 2 });
    expect(r.statusCode).toBe(409);
    expect(errCode(r)).toBe('lesson_overlap');
    expect((await k.db.eduLesson.findFirstOrThrow({ where: { id: l.id } })).lessonNumber).toBe(5);
    // A lesson never conflicts with itself.
    expect((await k.call('PATCH', `${E}/lessons/${l.id}`, 'admin', { span: 2 })).statusCode).toBe(
      200,
    );
  });

  it('two parallel creations of overlapping pairs: one wins, the other is a 409', async () => {
    const g = await group('КН-11');
    const rs = await Promise.all([
      addLesson(g, { lessonNumber: 1, span: 2 }),
      addLesson(g, { lessonNumber: 2, span: 2 }),
    ]);
    expect(rs.map((r) => r.statusCode).sort()).toEqual([201, 409]);
  });
});

describe('error codes of a missing group (404 group_not_found everywhere)', () => {
  it('another client or an unknown id: the same answer in every route', async () => {
    const id = await group('КН-11');
    const gone = 'no-such-group';
    const calls: [Parameters<Kit['call']>[0], string, string, unknown][] = [
      ['PATCH', `/groups/${id}`, 'other', { name: 'x' }],
      ['DELETE', `/groups/${id}`, 'other', undefined],
      ['POST', '/lessons', 'other', lesson(id)],
      ['POST', '/lessons', 'admin', lesson(gone)],
      [
        'POST',
        '/substitutions',
        'admin',
        { groupId: gone, date: '2026-12-23', lessonNumber: 1, cancelled: true },
      ],
      ['PATCH', `/groups/${gone}`, 'admin', { name: 'x' }],
      ['DELETE', `/groups/${gone}`, 'admin', undefined],
    ];
    for (const [m, u, who, body] of calls) {
      const r = await k.call(m, E + u, who, body);
      expect(r.statusCode, `${m} ${u} ${who}`).toBe(404);
      expect(errCode(r)).toBe('group_not_found');
    }
    const lessonId = json<{ id: string }>(await addLesson(id)).id;
    const move = await k.call('PATCH', `${E}/lessons/${lessonId}`, 'admin', { groupId: gone });
    expect(move.statusCode).toBe(404);
    expect(errCode(move)).toBe('group_not_found');
  });
});

describe('import with the span and the corpus', () => {
  const HEAD = [
    'Група / клас',
    'День тижня',
    'Номер пари (перший дзвінок)',
    'Предмет',
    'Пар (дзвінків)',
    'Корпус',
  ];
  const SCHOOL_HEAD = ['Група / клас', 'День тижня', 'Номер уроку', 'Предмет'];
  const post = (body: Json, path = '/lessons/import') => k.call('POST', E + path, 'admin', body);
  const preview = async (matrix: unknown[][], mode = 'replace') =>
    json<{ removed: number; removedChanges?: number; ok: boolean }>(
      await post({ matrix, mode }, '/lessons/import/preview'),
    );

  it('reads span and corpus in the university and writes the span', async () => {
    await setMode('higher');
    const m = [HEAD, ['КН-11', 'Середа', 1, 'Алгебра', 2, ''], ['КН-11', '3', 3, 'Фізика', '', '']];
    const r = await post({ matrix: m, mode: 'replace', expectedRemoved: 0 });
    expect(r.statusCode).toBe(200);
    const rows = await k.db.eduLesson.findMany({
      where: both(),
      orderBy: { lessonNumber: 'asc' },
    });
    expect(rows.map((l) => [l.lessonNumber, l.span])).toEqual([
      [1, 2],
      [3, 1],
    ]);
  });

  it('a school file may carry the span column (an export of pairs kept from a university), and it is checked', async () => {
    const m = [
      [...SCHOOL_HEAD, 'Пар (дзвінків)'],
      ['5-А', '1', 1, 'М', 3],
    ];
    expect((await post({ matrix: m, mode: 'replace', expectedRemoved: 0 })).statusCode).toBe(200);
    expect((await k.db.eduLesson.findFirstOrThrow({ where: both() })).span).toBe(3);
    const bad = [
      [...SCHOOL_HEAD, 'Пар (дзвінків)'],
      ['5-А', '1', 1, 'М', 3],
      ['5-А', '1', 2, 'Н', 1],
    ];
    const r = await post({ matrix: bad, mode: 'replace', expectedRemoved: 1 });
    expect(r.statusCode).toBe(422);
  });

  it('an add into a school is checked against the pairs that are already there', async () => {
    const g = await group('5-А');
    expect((await addLesson(g, { span: 2 })).statusCode).toBe(201);
    const m = [SCHOOL_HEAD, ['5-А', '3', 2, 'Н']];
    const r = await post({ matrix: m, mode: 'add' });
    expect(r.statusCode).toBe(422);
    expect(await k.db.eduLesson.count({ where: both() })).toBe(1);
  });

  it('the export of a school names the span when a pair of several bells exists', async () => {
    const g = await group('5-А');
    expect((await addLesson(g, { span: 2 })).statusCode).toBe(201);
    const res = await k.call('GET', `${E}/lessons`, 'admin');
    expect(json<{ items: { span: number }[] }>(res).items[0]!.span).toBe(2);
  });

  it('the corpus is the active branch or empty; another name is a row error and nothing is written', async () => {
    await setMode('higher');
    await k.db.branch.create({
      data: { organizationId: k.ids.org, name: 'Корпус 1', createdAt: new Date('2026-01-01') },
    });
    await k.db.branch.create({
      data: { organizationId: k.ids.org, name: 'Корпус 2', createdAt: new Date('2026-01-02') },
    });
    const ok = [HEAD, ['КН-11', '1', 1, 'А', 1, ' корпус 1 '], ['КН-11', '1', 3, 'Б', 1, '']];
    expect((await post({ matrix: ok, mode: 'add' })).statusCode).toBe(200);
    const bad = [HEAD, ['КН-21', '1', 1, 'А', 1, 'Корпус 2']];
    const r = await post({ matrix: bad, mode: 'add' });
    expect(r.statusCode).toBe(422);
    expect(json<{ errors: { row: number; code: string }[] }>(r).errors).toEqual([
      expect.objectContaining({ row: 2, code: 'corpus_other_branch' }),
    ]);
    expect(await k.db.eduGroup.count({ where: { ...both(), name: 'КН-21' } })).toBe(0);
  });

  it('an overlap inside the file or against a lesson already there is a row error', async () => {
    await setMode('higher');
    const g = await group('КН-11');
    await addLesson(g, { lessonNumber: 1, span: 2 });
    const clash = [HEAD, ['КН-11', '3', 3, 'А', 2, ''], ['КН-11', '3', 4, 'Б', 1, '']];
    const inFile = await post({ matrix: clash, mode: 'add' });
    expect(inFile.statusCode).toBe(422);
    expect(json<{ errors: { code: string }[] }>(inFile).errors[0]!.code).toBe('lesson_overlap');
    const vsDb = await post({ matrix: [HEAD, ['КН-11', '3', 2, 'В', 1, '']], mode: 'add' });
    expect(vsDb.statusCode).toBe(422);
    expect(json<{ errors: { code: string }[] }>(vsDb).errors[0]!.code).toBe('lesson_overlap');
    // Replacing the group removes its old lessons first, so the same row is fine there.
    const m = [HEAD, ['КН-11', '3', 2, 'В', 1, '']];
    const expectedRemoved = (await preview(m)).removed;
    expect(expectedRemoved).toBe(1);
    expect((await post({ matrix: m, mode: 'replace', expectedRemoved })).statusCode).toBe(200);
  });

  it('a replace is written only against the number the cabinet showed (409 import_changed)', async () => {
    const g = await group('5-А');
    await addLesson(g, { lessonNumber: 1 });
    await addLesson(g, { lessonNumber: 2 });
    const m = [SCHOOL_HEAD, ['5-А', '1', 1, 'Музика']];
    const seen = await preview(m);
    expect(seen.removed).toBe(2);
    for (const body of [
      { matrix: m, mode: 'replace' },
      { matrix: m, mode: 'replace', expectedRemoved: 1 },
    ]) {
      const r = await post(body);
      expect(r.statusCode).toBe(409);
      expect(errCode(r)).toBe('import_changed');
    }
    expect(await k.db.eduLesson.count({ where: both() })).toBe(2);
    expect((await post({ matrix: m, mode: 'replace', expectedRemoved: 2 })).statusCode).toBe(200);
    expect(await k.db.eduLesson.count({ where: both() })).toBe(1);
    // "Add" removes nothing and needs no number.
    expect(
      (await post({ matrix: [SCHOOL_HEAD, ['5-А', '2', 1, 'Х']], mode: 'add' })).statusCode,
    ).toBe(200);
  });

  it('empty cells do not wipe: an empty span stays 1, an empty teacher stays empty', async () => {
    await setMode('higher');
    const m = [
      [...HEAD, 'Викладач'],
      ['КН-11', '1', 1, 'А', '', '', ''],
    ];
    expect((await post({ matrix: m, mode: 'replace', expectedRemoved: 0 })).statusCode).toBe(200);
    expect(await k.db.eduLesson.findFirstOrThrow({ where: both() })).toMatchObject({
      span: 1,
      teacher: '',
    });
  });
});

describe('the all-corpuses screen', () => {
  let b1: { id: string };
  let b2: { id: string };
  beforeEach(async () => {
    b1 = await k.db.branch.create({
      data: { organizationId: k.ids.org, name: 'Головний', createdAt: new Date('2026-01-01') },
    });
    b2 = await k.db.branch.create({
      data: { organizationId: k.ids.org, name: 'Корпус 2', createdAt: new Date('2026-01-02') },
    });
  });
  afterEach(async () => {
    await k.db.screen.deleteMany({ where: both() });
  });
  const mkGroup = (name: string, branchId: string | null) =>
    k.db.eduGroup.create({ data: { organizationId: k.ids.org, branchId, name } });
  const bell = (branchId: string | null, from: string) =>
    k.db.eduBell.create({
      data: { organizationId: k.ids.org, branchId, number: 1, startTime: from, endTime: '23:00' },
    });
  const lessonRow = (groupId: string, branchId: string | null, span = 1) =>
    k.db.eduLesson.create({
      data: {
        organizationId: k.ids.org,
        branchId,
        groupId,
        weekday: 3,
        lessonNumber: 1,
        span,
        subject: 'Предмет',
      },
    });
  const bind = async (patch: Json, who = 'admin', floorId: string | null = null) => {
    const s = await k.pairScreen('Табло', floorId);
    const r = await k.call('PATCH', `/api/screens/${s.id}`, who, patch);
    return { s, r };
  };
  type St = {
    edu?: Json & {
      groups: { name: string; c?: number }[];
      corps?: { name: string; b?: unknown[] }[];
    };
  };
  const stateOf = async (token: string) =>
    json<St>(await k.player('GET', '/api/player/state', { token }));

  it('only in the university, only on an education screen without a group', async () => {
    const school = await bind({ template: 'education', eduAllBranches: true });
    expect(school.r.statusCode).toBe(400);
    expect(errCode(school.r)).toBe('all_branches_higher_only');
    await setMode('higher');
    const g = await mkGroup('КН-11', b1.id);
    const ok = await bind({ template: 'education', eduAllBranches: true });
    expect(ok.r.statusCode).toBe(200);
    expect(json(ok.r)).toMatchObject({ template: 'education', eduAllBranches: true });
    const withGroup = await bind({ template: 'education', eduAllBranches: true, eduGroupId: g.id });
    expect(withGroup.r.statusCode).toBe(400);
    const medical = await bind({ eduAllBranches: true });
    expect(medical.r.statusCode).toBe(400);
  });

  it('a group, another template or the plain "all groups" clear it', async () => {
    await setMode('higher');
    const g = await mkGroup('КН-11', b1.id);
    const { s } = await bind({ template: 'education', eduAllBranches: true });
    const patch = (body: Json) => k.call('PATCH', `/api/screens/${s.id}`, 'admin', body);
    expect(json(await patch({ eduGroupId: g.id }))).toMatchObject({
      eduGroupId: g.id,
      eduAllBranches: false,
    });
    await patch({ eduAllBranches: true, eduGroupId: null });
    expect(json(await patch({ template: 'medical' }))).not.toHaveProperty('eduAllBranches', true);
    expect((await k.db.screen.findFirstOrThrow({ where: { id: s.id } })).eduAllBranches).toBe(
      false,
    );
  });

  it('needs the access, and a limited account never binds it', async () => {
    await setMode('higher');
    await k.db.user.updateMany({ where: { login: 'edh-editor' }, data: { branchIds: [b1.id] } });
    const floor = await k.db.floor.create({
      data: { organizationId: k.ids.org, branchId: b1.id, number: 3, name: '3', shelter: '' },
    });
    try {
      const r = await bind({ template: 'education', eduAllBranches: true }, 'editor', floor.id);
      expect(r.r.statusCode).toBe(403);
      expect(errCode(r.r)).toBe('branch_forbidden');
    } finally {
      await k.db.user.updateMany({ where: { login: 'edh-editor' }, data: { branchIds: [] } });
      await k.login('editor');
    }
    await k.db.entitlement.deleteMany({
      where: { organizationId: k.ids.org, productCode: 'education' },
    });
    invalidateEntitlements(k.ids.org);
    const none = await bind({ template: 'education', eduAllBranches: true });
    expect(none.r.statusCode).toBe(403);
    expect(errCode(none.r)).toBe('product_not_available');
  });

  it('shows the groups of every corpus under its title with its own bells; NULL is the first corpus', async () => {
    await setMode('higher');
    const g1 = await mkGroup('КН-11', null);
    const g2 = await mkGroup('ФІ-12', b2.id);
    const g3 = await mkGroup('КН-21', b1.id);
    await bell(null, '08:30');
    await bell(b2.id, '09:00');
    await lessonRow(g1.id, null, 2);
    await lessonRow(g2.id, b2.id);
    await lessonRow(g3.id, b1.id);
    await k.db.eduHoliday.create({
      data: {
        organizationId: k.ids.org,
        branchId: b2.id,
        dateFrom: new Date('2026-12-23'),
        dateTo: new Date('2026-12-23'),
        title: 'Лише корпус 2',
      },
    });
    const { s } = await bind({ template: 'education', eduAllBranches: true });
    const edu = playerEduSchema.parse((await stateOf(s.token)).edu);
    expect(edu).toMatchObject({ mode: 'higher', all: true, own: null, bells: [] });
    expect(edu.corps!.map((c) => c.name)).toEqual(['Головний', 'Корпус 2']);
    expect(edu.corps![0]!.b).toEqual([{ n: 1, from: '08:30', to: '23:00' }]);
    expect(edu.corps![1]!.b).toEqual([{ n: 1, from: '09:00', to: '23:00' }]);
    expect(edu.groups.map((g) => [g.name, g.c])).toEqual([
      ['КН-11', 0],
      ['КН-21', 0],
      ['ФІ-12', 1],
    ]);
    expect(edu.lessons.map((l) => l.k).sort()).toEqual([2, undefined, undefined]);
    expect(edu.holidays).toEqual([expect.objectContaining({ title: 'Лише корпус 2', c: 1 })]);
  });

  it('a tariff of some branches shows only those corpuses', async () => {
    await setMode('higher');
    await mkGroup('КН-11', b1.id);
    await mkGroup('ФІ-12', b2.id);
    const { s } = await bind({ template: 'education', eduAllBranches: true });
    await grant([b2.id]);
    const edu = playerEduSchema.parse((await stateOf(s.token)).edu);
    expect(edu.corps!.map((c) => c.name)).toEqual(['Корпус 2']);
    expect(edu.groups.map((g) => g.name)).toEqual(['ФІ-12']);
    // A tariff that covers no existing branch shows nothing.
    await grant(['no-such-branch']);
    expect((await stateOf(s.token)).edu).toBeNull();
  });

  it('switching the clinic back to a school turns the board into the plain school one', async () => {
    await setMode('higher');
    await mkGroup('КН-11', b1.id);
    const { s } = await bind({ template: 'education', eduAllBranches: true });
    await setMode('school');
    const edu = playerEduSchema.parse((await stateOf(s.token)).edu);
    expect(edu.mode).toBeUndefined();
    expect(edu.corps).toBeUndefined();
    expect(edu.all).toBeUndefined();
  });

  it('a switch back to a school clears the flag of the screens, so a later switch does not revive it', async () => {
    await setMode('higher');
    await mkGroup('КН-11', b1.id);
    const { s } = await bind({ template: 'education', eduAllBranches: true });
    await setMode('school');
    expect((await k.db.screen.findFirstOrThrow({ where: { id: s.id } })).eduAllBranches).toBe(
      false,
    );
  });
});

describe('after the review (ADR 0056)', () => {
  it('the overview counts the pairs of several bells, for the question of the switch back', async () => {
    await setMode('higher');
    const g = await group('КН-11');
    await addLesson(g, { span: 2 });
    await addLesson(g, { lessonNumber: 4 });
    const o = json<{ multiBellLessons: number }>(await k.call('GET', `${E}/overview`, 'admin'));
    expect(o.multiBellLessons).toBe(1);
  });

  it('a substitution on the second bell of a pair is refused (409), on its first bell it is fine', async () => {
    const g = await group('5-А');
    await addLesson(g, { span: 2, weekday: 3 });
    const sub = (n: number) =>
      k.call('POST', `${E}/substitutions`, 'admin', {
        groupId: g,
        date: '2026-12-23',
        lessonNumber: n,
        cancelled: true,
      });
    const inside = await sub(2);
    expect(inside.statusCode).toBe(409);
    expect(errCode(inside)).toBe('substitution_inside_pair');
    expect((await sub(1)).statusCode).toBe(201);
  });

  it('the bells answer says how many pairs now stand on a bell that is gone', async () => {
    const g = await group('5-А');
    await addLesson(g, { span: 2, lessonNumber: 1 });
    await addLesson(g, { lessonNumber: 5, weekday: 4 });
    const bells = [
      { number: 1, startTime: '08:00', endTime: '08:45' },
      { number: 2, startTime: '08:50', endTime: '09:35' },
    ];
    const r = json<{ orphanLessons: number }>(
      await k.call('PUT', `${E}/bells`, 'admin', { bells }),
    );
    expect(r.orphanLessons).toBe(1);
    const r2 = json<{ orphanLessons: number }>(
      await k.call('PUT', `${E}/bells`, 'admin', { bells: bells.slice(0, 1) }),
    );
    expect(r2.orphanLessons).toBe(2);
  });
});

describe('the state of a university board', () => {
  it('a group screen and an all-groups screen name their corpus; a school carries none of it', async () => {
    const b1 = await k.db.branch.create({
      data: { organizationId: k.ids.org, name: 'Головний', createdAt: new Date('2026-01-01') },
    });
    const g = await k.db.eduGroup.create({
      data: { organizationId: k.ids.org, branchId: b1.id, name: 'КН-11' },
    });
    await k.db.eduLesson.create({
      data: {
        organizationId: k.ids.org,
        branchId: b1.id,
        groupId: g.id,
        weekday: 3,
        lessonNumber: 1,
        span: 2,
        subject: 'А',
      },
    });
    const s = await k.pairScreen('Група');
    await k.call('PATCH', `/api/screens/${s.id}`, 'admin', {
      template: 'education',
      eduGroupId: g.id,
    });
    const read = async () =>
      json<{ edu: Json }>(await k.player('GET', '/api/player/state', { token: s.token })).edu;
    const school = await read();
    expect(school).not.toHaveProperty('mode');
    expect(school).not.toHaveProperty('corps');
    expect((school.lessons as { k?: number }[])[0]!.k).toBe(2);
    await setMode('higher');
    const higher = playerEduSchema.parse(await read());
    expect(higher.mode).toBe('higher');
    expect(higher.corps).toEqual([{ name: 'Головний' }]);
    expect(higher.groups[0]).toMatchObject({ name: 'КН-11', c: 0 });
  });

  it('says "cut" only when a list reached its limit', async () => {
    const g = await k.db.eduGroup.create({ data: { organizationId: k.ids.org, name: '5-А' } });
    const s = await k.pairScreen('Група');
    await k.call('PATCH', `/api/screens/${s.id}`, 'admin', {
      template: 'education',
      eduGroupId: g.id,
    });
    const read = async () =>
      json<{ edu: { cut?: true; lessons: unknown[] } }>(
        await k.player('GET', '/api/player/state', { token: s.token, bumpFirst: true }),
      ).edu;
    const data = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        organizationId: k.ids.org,
        groupId: g.id,
        weekday: (i % 7) + 1,
        lessonNumber: (i % 14) + 1,
        subject: `П${i}`,
      }));
    await k.db.eduLesson.createMany({ data: data(EDU_LIMITS.lessons) });
    const full = await read();
    expect(full.lessons).toHaveLength(EDU_LIMITS.lessons);
    expect(full.cut).toBeUndefined();
    await k.db.eduLesson.createMany({ data: data(1) });
    const over = await read();
    expect(over.lessons).toHaveLength(EDU_LIMITS.lessons);
    expect(over.cut).toBe(true);
  }, 60_000);

  it('a list over the limit is cut evenly over the weekdays: a late day does not vanish silently', async () => {
    const g = await k.db.eduGroup.create({ data: { organizationId: k.ids.org, name: '5-А' } });
    const s = await k.pairScreen('Група');
    await k.call('PATCH', `/api/screens/${s.id}`, 'admin', {
      template: 'education',
      eduGroupId: g.id,
    });
    const row = (weekday: number, i: number) => ({
      organizationId: k.ids.org,
      groupId: g.id,
      weekday,
      lessonNumber: (i % 14) + 1,
      subject: `П${i}`,
    });
    await k.db.eduLesson.createMany({
      data: [
        ...Array.from({ length: EDU_LIMITS.lessons }, (_, i) => row(1, i)),
        ...Array.from({ length: 5 }, (_, i) => row(7, i)),
      ],
    });
    const edu = json<{ edu: { cut?: true; lessons: { d: number }[] } }>(
      await k.player('GET', '/api/player/state', { token: s.token, bumpFirst: true }),
    ).edu;
    expect(edu.cut).toBe(true);
    expect(edu.lessons.length).toBeLessThanOrEqual(EDU_LIMITS.lessons);
    expect(edu.lessons.filter((l) => l.d === 7)).toHaveLength(5);
  }, 60_000);

  it('the groups are cut too, and an all-corpuses board gives every corpus its share', async () => {
    await setMode('higher');
    const b1 = await k.db.branch.create({
      data: { organizationId: k.ids.org, name: 'Корпус 1', createdAt: new Date('2026-01-01') },
    });
    const b2 = await k.db.branch.create({
      data: { organizationId: k.ids.org, name: 'Корпус 2', createdAt: new Date('2026-01-02') },
    });
    await k.db.eduGroup.createMany({
      data: Array.from({ length: EDU_LIMITS.groups }, (_, i) => ({
        organizationId: k.ids.org,
        branchId: b1.id,
        name: `А-${i}`,
        sortOrder: i,
      })),
    });
    await k.db.eduGroup.createMany({
      data: [1, 2, 3].map((i) => ({
        organizationId: k.ids.org,
        branchId: b2.id,
        name: `Б-${i}`,
        sortOrder: 1000 + i,
      })),
    });
    const s = await k.pairScreen('Усі корпуси');
    expect(
      (
        await k.call('PATCH', `/api/screens/${s.id}`, 'admin', {
          template: 'education',
          eduAllBranches: true,
        })
      ).statusCode,
    ).toBe(200);
    const edu = json<{
      edu: { cut?: true; groups: { name: string; c?: number }[] };
    }>(await k.player('GET', '/api/player/state', { token: s.token, bumpFirst: true })).edu;
    expect(edu.cut).toBe(true);
    expect(edu.groups.length).toBeLessThanOrEqual(EDU_LIMITS.groups);
    expect(edu.groups.filter((g) => g.c === 1).map((g) => g.name)).toEqual(['Б-1', 'Б-2', 'Б-3']);
  }, 60_000);
});

describe('binding a screen to a group of a branch the tariff does not cover', () => {
  it('is refused with branch_not_allowed (the branch of the group is checked, not only the screen)', async () => {
    const b1 = await k.db.branch.create({
      data: { organizationId: k.ids.org, name: 'К1', createdAt: new Date('2026-01-01') },
    });
    const b2 = await k.db.branch.create({
      data: { organizationId: k.ids.org, name: 'К2', createdAt: new Date('2026-01-02') },
    });
    const g2 = await k.db.eduGroup.create({
      data: { organizationId: k.ids.org, branchId: b2.id, name: 'Чужа' },
    });
    const g1 = await k.db.eduGroup.create({
      data: { organizationId: k.ids.org, branchId: b1.id, name: 'Своя' },
    });
    await grant([b1.id]);
    const s = await k.pairScreen('Екран');
    await k.db.screen.update({ where: { id: s.id }, data: { branchId: b1.id } });
    const bad = await k.call('PATCH', `/api/screens/${s.id}`, 'admin', {
      template: 'education',
      eduGroupId: g2.id,
    });
    expect(bad.statusCode).toBe(403);
    expect(errCode(bad)).toBe('branch_not_allowed');
    const ok = await k.call('PATCH', `/api/screens/${s.id}`, 'admin', {
      template: 'education',
      eduGroupId: g1.id,
    });
    expect(ok.statusCode).toBe(200);
  });
});

describe('the demo university', () => {
  it('fills a clinic in higher mode, with two corpuses, once', async () => {
    const r = await seedEducationDemo(k.db, k.ids.org, new Date(), 'higher');
    expect(r).toMatchObject({ seeded: true, mode: 'higher' });
    expect((await k.db.eduSettings.findFirstOrThrow({ where: both() })).mode).toBe('higher');
    expect(await k.db.branch.count({ where: both() })).toBe(2);
    expect(await k.db.eduLesson.count({ where: { ...both(), span: 2 } })).toBeGreaterThan(10);
    expect(await k.db.eduGroup.count({ where: { ...both(), branchId: null } })).toBe(0);
    const again = await seedEducationDemo(k.db, k.ids.org, new Date(), 'higher');
    expect(again.seeded).toBe(false);
  });

  it('the tool fills an EMPTY organization only, whatever the flags say', async () => {
    await expect(assertDemoTargetEmpty(k.db, k.ids.org)).rejects.toBeInstanceOf(DemoTargetRefusal);
  });

  it('an organization with halls, stops or several branches is no target of the tool either', async () => {
    const org = await k.db.organization.create({ data: { name: 'edh demo target' } });
    try {
      await expect(assertDemoTargetEmpty(k.db, org.id)).resolves.toBeUndefined();
      await k.db.branch.create({ data: { organizationId: org.id, name: 'Філія 1' } });
      await expect(assertDemoTargetEmpty(k.db, org.id)).resolves.toBeUndefined();
      await k.db.branch.create({ data: { organizationId: org.id, name: 'Філія 2' } });
      await expect(assertDemoTargetEmpty(k.db, org.id)).rejects.toBeInstanceOf(DemoTargetRefusal);
      await k.db.branch.deleteMany({ where: { organizationId: org.id, name: 'Філія 2' } });
      await k.db.cultureVenue.create({ data: { organizationId: org.id, name: 'Зал' } });
      await expect(assertDemoTargetEmpty(k.db, org.id)).rejects.toBeInstanceOf(DemoTargetRefusal);
      await k.db.cultureVenue.deleteMany({ where: { organizationId: org.id } });
      await k.db.transportStop.create({ data: { organizationId: org.id, name: 'Зупинка' } });
      await expect(assertDemoTargetEmpty(k.db, org.id)).rejects.toBeInstanceOf(DemoTargetRefusal);
    } finally {
      await k.db.transportStop.deleteMany({ where: { organizationId: org.id } });
      await k.db.cultureVenue.deleteMany({ where: { organizationId: org.id } });
      await k.db.branch.deleteMany({ where: { organizationId: org.id } });
      await k.db.organization.delete({ where: { id: org.id } });
    }
  });

  it('the access and the data of the demo are one transaction: the entitlement is not written outside it', async () => {
    const org = await k.db.organization.create({ data: { name: 'edh demo atomic' } });
    try {
      const spy = vi.spyOn(k.db, '$transaction');
      await seedEducationDemo(k.db, org.id, new Date(), 'higher');
      // One transaction opened for the whole demo (the entitlement is made inside it, not before it).
      expect(spy).toHaveBeenCalledTimes(1);
      expect(await k.db.entitlement.count({ where: { organizationId: org.id } })).toBe(1);
      spy.mockRestore();
    } finally {
      await k.db.eduLesson.deleteMany({ where: { organizationId: org.id } });
      await k.db.eduBell.deleteMany({ where: { organizationId: org.id } });
      await k.db.eduGroup.deleteMany({ where: { organizationId: org.id } });
      await k.db.eduSettings.deleteMany({ where: { organizationId: org.id } });
      await k.db.entitlement.deleteMany({ where: { organizationId: org.id } });
      await k.db.branch.deleteMany({ where: { organizationId: org.id } });
      await k.db.organization.delete({ where: { id: org.id } });
    }
  });

  it('never turns a school with groups into a university', async () => {
    await group('5-А');
    const r = await seedEducationDemo(k.db, k.ids.org, new Date(), 'higher');
    expect(r.seeded).toBe(false);
    expect(await k.db.eduSettings.count({ where: { ...both(), mode: 'higher' } })).toBe(0);
  });
});

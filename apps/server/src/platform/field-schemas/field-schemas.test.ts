// СФ-1, СА-9 (ADR 0049): the field schemas of the platform, their versions and the Excel routes.
import { randomUUID } from 'node:crypto';
import { FIELD_LIMITS } from '@medtablo/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeClientsKit, type ClientsKit } from '../clients/test-support.js';
import { errCode } from '../test-kit.js';

const TAG = `fs${randomUUID().slice(0, 6)}`;
const BASE = '/field-schemas';
let c: ClientsKit;

const field = (key: string, over: Record<string, unknown> = {}) => ({
  key,
  type: 'text',
  label: { uk: `Поле ${key}`, en: `Field ${key}` },
  ...over,
});
const doc = (...fields: unknown[]) => ({ v: 1, fields });
const create = (code: string, d: unknown = doc(field('title', { required: true })), over = {}) =>
  c.as('owner')('POST', BASE, {
    productCode: 'education',
    code: `${TAG}${code}`,
    name: `Схема ${code}`,
    doc: d,
    reason: 'нова схема',
    ...over,
  });
// A product holds ten schemas at most: the tests spread theirs.
const PRODUCTS = ['education', 'culture', 'sport'];
let made_ = 0;
const make = async (code: string, d?: unknown) => {
  const res = await create(code, d, { productCode: PRODUCTS[made_++ % PRODUCTS.length] });
  expect(res.statusCode).toBe(201);
  return res.json() as {
    id: string;
    productCode: string;
    version: number;
    doc: { fields: unknown[] };
  };
};
const put = (id: string, body: Record<string, unknown>, who: 'owner' | 'manager' = 'owner') =>
  c.as(who)('PUT', `${BASE}/${id}`, { reason: 'правка', confirmWarnings: false, ...body });

beforeAll(async () => {
  c = await makeClientsKit('pfs');
}, 600_000);
afterAll(async () => {
  await c.k.db.fieldSchema.deleteMany({ where: { code: { startsWith: TAG } } });
  await c.close();
});

describe('who may', () => {
  it('owner and manager read and write, an anonymous visitor gets 401', async () => {
    const made = await make('roles');
    for (const who of ['owner', 'manager'] as const) {
      expect((await c.as(who)('GET', BASE)).statusCode).toBe(200);
      expect((await c.as(who)('GET', `${BASE}/${made.id}`)).statusCode).toBe(200);
    }
    const byManager = await put(
      made.id,
      {
        name: 'Нова',
        doc: doc(field('title')),
        expectedVersion: 1,
      },
      'manager',
    );
    expect(byManager.statusCode).toBe(200);
    for (const [method, url, payload] of [
      ['GET', BASE],
      ['GET', `${BASE}/${made.id}`],
      ['POST', BASE, {}],
      ['PUT', `${BASE}/${made.id}`, {}],
      ['POST', `${BASE}/${made.id}/excel-template`, {}],
      ['POST', `${BASE}/${made.id}/excel-validate`, { matrix: [] }],
    ] as const) {
      expect((await c.as(null)(method, url, payload)).statusCode, url).toBe(401);
    }
  });
});

describe('create and read', () => {
  it('stores version 1 with a revision and fills the defaults', async () => {
    const made = await make('one');
    expect(made.version).toBe(1);
    const got = (await c.as('manager')('GET', `${BASE}/${made.id}`)).json() as {
      productCode: string;
      fieldCount: number;
      doc: { fields: { showInTable: boolean }[] };
      revisions: { version: number; reason: string; updatedBy: string }[];
    };
    expect(got).toMatchObject({ productCode: made.productCode, fieldCount: 1 });
    expect(got.doc.fields[0]!.showInTable).toBe(true);
    expect(got.revisions).toEqual([
      expect.objectContaining({ version: 1, reason: 'нова схема', updatedBy: c.k.email('owner') }),
    ]);
    const list = (await c.as('owner')('GET', `${BASE}?productCode=${made.productCode}`)).json() as {
      items: { id: string }[];
    };
    expect(list.items.some((i) => i.id === made.id)).toBe(true);
    const other = (await c.as('owner')('GET', `${BASE}?productCode=transport`)).json() as {
      items: { id: string }[];
    };
    expect(other.items.some((i) => i.id === made.id)).toBe(false);
  });

  it('refuses a bad document, a reason that is missing, a wrong code and an unknown product', async () => {
    const cases: [Record<string, unknown>, number, string?][] = [
      [{ doc: doc(field('a'), field('a')) }, 400],
      [{ doc: doc(field('id')) }, 400],
      [{ doc: doc(field('__proto__')) }, 400],
      [{ doc: { v: 1, fields: [], extra: 1 } }, 400],
      [{ doc: doc(...Array.from({ length: 41 }, (_v, i) => field(`k${i}`))) }, 400],
      [{ reason: '' }, 400],
      [{ code: 'Bad Code' }, 400],
      [{ productCode: 'nope' }, 404, 'product_not_found'],
      [{ extra: true }, 400],
    ];
    for (const [over, status, code] of cases) {
      const res = await create(`bad${Math.random().toString(36).slice(2, 6)}`, undefined, over);
      expect(res.statusCode, JSON.stringify(over).slice(0, 60)).toBe(status);
      if (code) expect(errCode(res)).toBe(code);
    }
  });

  it('one code once per product, ten schemas per product', async () => {
    const first = await make('dup');
    expect(errCode(await create('dup', undefined, { productCode: first.productCode }))).toBe(
      'code_taken',
    );
    const other = await c.as('owner')('POST', BASE, {
      productCode: 'transport',
      code: `${TAG}dup`,
      name: 'x',
      doc: doc(),
      reason: 'r',
    });
    expect(other.statusCode).toBe(201);
    const room = FIELD_LIMITS.schemasPerProduct - 1;
    for (let i = 0; i < room + 1; i++) {
      const res = await c.as('owner')('POST', BASE, {
        productCode: 'transport',
        code: `${TAG}n${i}`,
        name: 'x',
        doc: doc(),
        reason: 'r',
      });
      if (i < room) expect(res.statusCode).toBe(201);
      else expect(errCode(res)).toBe('schema_limit');
    }
  });

  it('an unknown or malformed id is 404 or 400', async () => {
    expect((await c.as('owner')('GET', `${BASE}/nope`)).statusCode).toBe(404);
    expect((await c.as('owner')('GET', `${BASE}/a%20b`)).statusCode).toBe(400);
  });
});

describe('versions', () => {
  it('every save is a version with its reason; the history is readable', async () => {
    const made = await make('ver');
    const r2 = await put(made.id, {
      name: 'Друга',
      doc: doc(field('title'), field('room')),
      expectedVersion: 1,
      reason: 'додано кабінет',
    });
    expect(r2.statusCode).toBe(200);
    expect(r2.json()).toMatchObject({ version: 2, fieldCount: 2, name: 'Друга' });
    const rev1 = (await c.as('owner')('GET', `${BASE}/${made.id}/revisions/1`)).json() as {
      doc: { fields: unknown[] };
      reason: string;
    };
    expect(rev1.doc.fields).toHaveLength(1);
    expect(rev1.reason).toBe('нова схема');
    expect((await c.as('owner')('GET', `${BASE}/${made.id}/revisions/9`)).statusCode).toBe(404);
    const got = (await c.as('owner')('GET', `${BASE}/${made.id}`)).json() as {
      revisions: { version: number; reason: string }[];
    };
    expect(got.revisions.map((r) => r.version)).toEqual([2, 1]);
    expect(got.revisions[0]!.reason).toBe('додано кабінет');
  });

  it('a stale version is 409 and nothing is saved; a save with no change is refused', async () => {
    const made = await make('stale');
    expect(
      (await put(made.id, { name: 'A', doc: doc(field('title')), expectedVersion: 1 })).statusCode,
    ).toBe(200);
    const stale = await put(made.id, { name: 'B', doc: doc(field('other')), expectedVersion: 1 });
    expect(stale.statusCode).toBe(409);
    expect(errCode(stale)).toBe('version_conflict');
    const same = await put(made.id, { name: 'A', doc: doc(field('title')), expectedVersion: 2 });
    expect(errCode(same)).toBe('nothing_changed');
    const got = (await c.as('owner')('GET', `${BASE}/${made.id}`)).json() as { version: number };
    expect(got.version).toBe(2);
  });

  it('two saves at once: one wins, the other is a conflict', async () => {
    const made = await make('race');
    const [a, b] = await Promise.all([
      put(made.id, { name: 'A', doc: doc(field('a')), expectedVersion: 1, confirmWarnings: true }),
      put(
        made.id,
        { name: 'B', doc: doc(field('b')), expectedVersion: 1, confirmWarnings: true },
        'manager',
      ),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    const got = (await c.as('owner')('GET', `${BASE}/${made.id}`)).json() as { version: number };
    expect(got.version).toBe(2);
  });

  it('the type of an existing key cannot change', async () => {
    const made = await make('type');
    const res = await put(made.id, {
      name: 'x',
      doc: doc(field('title', { type: 'number' })),
      expectedVersion: 1,
      confirmWarnings: true,
    });
    expect(res.statusCode).toBe(400);
    expect(errCode(res)).toBe('schema_change_forbidden');
    expect((res.json() as { error: { details: unknown } }).error.details).toEqual([
      { key: 'title', code: 'type_change_forbidden' },
    ]);
    const ok = await put(made.id, {
      name: 'x',
      doc: doc(field('title2', { type: 'number' })),
      expectedVersion: 1,
      confirmWarnings: true,
    });
    expect(ok.statusCode).toBe(200);
  });

  it('a key removed earlier cannot come back with another type', async () => {
    const made = await make('retired');
    expect(
      (
        await put(made.id, {
          name: 'x',
          doc: doc(field('other')),
          expectedVersion: 1,
          confirmWarnings: true,
        })
      ).statusCode,
    ).toBe(200);
    const back = await put(made.id, {
      name: 'x',
      doc: doc(field('other'), field('title', { type: 'number' })),
      expectedVersion: 2,
      confirmWarnings: true,
    });
    expect(back.statusCode).toBe(400);
    expect((back.json() as { error: { details: unknown } }).error.details).toEqual([
      { key: 'title', code: 'key_retired' },
    ]);
    const same = await put(made.id, {
      name: 'x',
      doc: doc(field('other'), field('title')),
      expectedVersion: 2,
      confirmWarnings: true,
    });
    expect(same.statusCode).toBe(200);
  });

  it('"nothing changed" is reported before the warnings', async () => {
    const made = await make('same');
    const res = await put(made.id, {
      name: `Схема same`,
      doc: doc(field('title', { required: true })),
      expectedVersion: 1,
    });
    expect(errCode(res)).toBe('nothing_changed');
  });

  it('a risky change needs a confirmation and lists what it touches', async () => {
    const made = await make(
      'warn',
      doc(
        field('title'),
        field('kind', {
          type: 'select',
          options: [
            { value: 'a', label: { uk: 'А', en: 'A' } },
            { value: 'b', label: { uk: 'Б', en: 'B' } },
          ],
        }),
      ),
    );
    const risky = {
      name: 'x',
      doc: doc(
        field('kind', {
          type: 'select',
          options: [{ value: 'a', label: { uk: 'А', en: 'A' } }],
        }),
      ),
      expectedVersion: 1,
    };
    const first = await put(made.id, risky);
    expect(first.statusCode).toBe(409);
    expect(errCode(first)).toBe('schema_warnings');
    expect((first.json() as { error: { details: unknown[] } }).error.details).toEqual(
      expect.arrayContaining([
        { key: 'title', code: 'field_removed' },
        { key: 'kind', code: 'option_removed' },
      ]),
    );
    expect((await put(made.id, { ...risky, confirmWarnings: true })).statusCode).toBe(200);
  });

  it('keeps the last 20 revisions only', async () => {
    const made = await make('keep');
    let version = 1;
    for (let i = 0; i < FIELD_LIMITS.revisionsKept + 2; i++) {
      const res = await put(made.id, {
        name: `n${i}`,
        doc: doc(field('title')),
        expectedVersion: version,
      });
      expect(res.statusCode).toBe(200);
      version += 1;
    }
    const rows = await c.k.db.fieldSchemaRevision.findMany({
      where: { schemaId: made.id },
      orderBy: { version: 'asc' },
    });
    expect(rows).toHaveLength(FIELD_LIMITS.revisionsKept);
    expect(rows[0]!.version).toBe(version - FIELD_LIMITS.revisionsKept + 1);
    expect(rows.at(-1)!.version).toBe(version);
  });

  it('a corrupt stored document is replaced, not a crash', async () => {
    const made = await make('corrupt');
    await c.k.db.fieldSchema.update({
      where: { id: made.id },
      data: { doc: { v: 9, fields: [] } },
    });
    const got = (await c.as('owner')('GET', `${BASE}/${made.id}`)).json() as {
      doc: { fields: unknown[] };
    };
    expect(got.doc.fields).toEqual([]);
    expect(
      (await put(made.id, { name: 'x', doc: doc(field('title')), expectedVersion: 1 })).statusCode,
    ).toBe(200);
  });
});

describe('journal', () => {
  it('records the schema, the version and the reason, never the labels', async () => {
    const made = await make(
      'jr',
      doc(field('secretlabel', { label: { uk: 'ТАЄМНА МІТКА', en: 'X' } })),
    );
    const rows = await c.k.db.auditLog.findMany({
      where: { entity: 'field_schema', entityId: made.id },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'field_schema.create', reason: 'нова схема' });
    expect(JSON.stringify(rows)).not.toContain('ТАЄМНА МІТКА');
    await put(made.id, {
      name: 'y',
      doc: doc(field('other')),
      expectedVersion: 1,
      confirmWarnings: true,
    });
    const after = await c.k.db.auditLog.findMany({
      where: { entity: 'field_schema', entityId: made.id, action: 'field_schema.update' },
    });
    expect(after[0]!.after).toMatchObject({ version: 2, fields: 1 });
  });
});

describe('Excel', () => {
  const schema = doc(
    field('title', { required: true, maxLength: 10 }),
    field('places', { type: 'number', min: 0, max: 100 }),
  );

  it('gives the template of the schema in the asked language', async () => {
    const made = await make('xl', schema);
    const uk = (await c.as('manager')('POST', `${BASE}/${made.id}/excel-template`, {})).json() as {
      fileName: string;
      data: string[][];
      hints: string[][];
    };
    expect(uk.fileName).toBe(`${made.productCode}-${TAG}xl-uk.xlsx`);
    expect(uk.data).toEqual([['Поле title *', 'Поле places']]);
    expect(uk.hints[1]![0]).toBe('title');
    const en = (
      await c.as('owner')('POST', `${BASE}/${made.id}/excel-template`, { lang: 'en' })
    ).json() as { data: string[][] };
    expect(en.data[0]![0]).toBe('Field title *');
    const none = await c.as('owner')('POST', `${BASE}/${made.id}/excel-template`);
    expect(none.statusCode).toBe(200);
    expect(
      (await c.as('owner')('POST', `${BASE}/${made.id}/excel-template`, { lang: 'de' })).statusCode,
    ).toBe(400);
    expect((await c.as('owner')('POST', `${BASE}/nope/excel-template`, {})).statusCode).toBe(404);
  });

  it('checks the rows and saves nothing', async () => {
    const made = await make('xv', schema);
    const before = await c.k.db.fieldSchema.findUniqueOrThrow({ where: { id: made.id } });
    const res = await c.as('owner')('POST', `${BASE}/${made.id}/excel-validate`, {
      matrix: [
        ['Поле title *', 'Поле places'],
        ['Алгебра', 12],
        ['', 5],
        ['Дуже довга назва', 500],
        [],
      ],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      rowCount: 3,
      validCount: 1,
      truncated: false,
      errors: [
        { row: 3, key: 'title', code: 'required' },
        { row: 4, key: 'title', code: 'too_long' },
        { row: 4, key: 'places', code: 'out_of_range' },
      ],
    });
    const after = await c.k.db.fieldSchema.findUniqueOrThrow({ where: { id: made.id } });
    expect(after.version).toBe(before.version);
    expect(await c.k.db.fieldSchemaRevision.count({ where: { schemaId: made.id } })).toBe(1);
  });

  it('reports a missing header, formulas as text, and bad bodies', async () => {
    const made = await make('xh', schema);
    const call = (payload: unknown) =>
      c.as('owner')('POST', `${BASE}/${made.id}/excel-validate`, payload as object);
    expect((await call({ matrix: [['x'], ['y']] })).json()).toMatchObject({
      errors: [{ row: 0, code: 'header_not_found' }],
    });
    expect((await call({ matrix: [] })).json()).toMatchObject({
      errors: [{ code: 'empty_file' }],
    });
    const formula = (await call({ matrix: [['title'], ['=1+1']] })).json() as {
      validCount: number;
    };
    expect(formula.validCount).toBe(1);
    expect((await call({})).statusCode).toBe(400);
    expect((await call({ matrix: 'x' })).statusCode).toBe(400);
    expect((await call({ matrix: [[{ a: 1 }]] })).statusCode).toBe(400);
    expect((await call({ matrix: [['title']], extra: 1 })).statusCode).toBe(400);
    expect((await call({ matrix: [Array.from({ length: 200 }, () => 'a')] })).statusCode).toBe(400);
    const huge = [['title'], ...Array.from({ length: 3000 }, () => ['a'])];
    expect((await call({ matrix: huge })).statusCode).toBe(400);
    const tooBig = { matrix: [['title'], ['x'.repeat(2_200_000)]] };
    expect([400, 413]).toContain((await call(tooBig)).statusCode);
  });

  it('a schema without fields is refused before the matrix is read', async () => {
    const made = await make('emptyfirst', doc());
    const res = await c.as('owner')('POST', `${BASE}/${made.id}/excel-validate`, {
      matrix: Array.from({ length: 5 }, () => [' '.repeat(3000) + '*']),
    });
    expect(res.statusCode).toBe(409);
    expect(errCode(res)).toBe('schema_empty');
  });

  it('refuses a schema without fields', async () => {
    const made = await make('xe', doc());
    const res = await c.as('owner')('POST', `${BASE}/${made.id}/excel-validate`, {
      matrix: [['a']],
    });
    expect(errCode(res)).toBe('schema_empty');
  });
});

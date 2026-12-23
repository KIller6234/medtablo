// СФ-1 (ADR 0049): the cabinet side of the field schemas, the own fields of a clinic.
import { FIELD_LIMITS } from '@medtablo/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { purgeAuditLog } from '../../../../tests/support/purge-platform-audit.js';
import { supportVerdict } from '../auth/impersonation-policy.js';
import { errCode, makeKit, type Kit } from '../screens/test-kit.js';
import { READ_ONLY_EXEMPT } from '../access-mode.js';

let k: Kit;
const CODE = 'fsc-test';
const url = (p: string) => `/api/field-schemas/${p}`;
const own = (key: string, over: Record<string, unknown> = {}) => ({
  key,
  type: 'text',
  label: { uk: `Поле ${key}`, en: `Field ${key}` },
  ...over,
});
const put = (p: string, fields: unknown[], who = 'admin', confirmWarnings = true) =>
  k.call('PUT', `${url(p)}/custom-fields`, who, { fields, confirmWarnings });
const both = () => ({ organizationId: { in: [k.ids.org, k.ids.other] } });
const access = (organizationId: string, productCode: string, status: 'active' | 'closed') =>
  k.db.entitlement.create({
    data: {
      organizationId,
      productCode,
      limits: { screens: 5, branches: 1, users: 3 },
      startsAt: new Date('2026-01-01T00:00:00Z'),
      endsAt: new Date('2099-01-01T00:00:00Z'),
      status,
      createdBy: 'test',
    },
  });

beforeAll(async () => {
  k = await makeKit({ prefix: 'fsc' });
  await access(k.ids.org, 'education', 'active');
  await access(k.ids.other, 'education', 'active');
  await access(k.ids.org, 'sport', 'closed');
  await k.db.fieldSchema.deleteMany({ where: { code: CODE } });
  await k.db.fieldSchema.create({
    data: {
      productCode: 'education',
      code: CODE,
      name: 'Розклад',
      version: 3,
      updatedBy: 'test',
      doc: { v: 1, fields: [{ ...own('title'), required: true, hint: { uk: '', en: '' } }] },
    },
  });
}, 600_000);
afterAll(async () => {
  await k.db.fieldSchema.deleteMany({ where: { code: CODE } });
  await k.db.customField.deleteMany({ where: both() });
  await k.db.entitlement.deleteMany({ where: both() });
  await purgeAuditLog(k.db, [k.ids.org, k.ids.other]);
  await k.close();
});

describe('reading', () => {
  it('every signed-in role reads, an anonymous visitor does not', async () => {
    for (const who of ['admin', 'editor', 'viewer']) {
      expect((await k.call('GET', url('education'), who)).statusCode, who).toBe(200);
    }
    expect((await k.call('GET', url('education'))).statusCode).toBe(401);
  });

  it('gives the platform schemas, the own fields and the limit', async () => {
    const res = (await k.call('GET', url('education'), 'viewer')).json() as {
      schemas: { code: string; version: number; fields: { key: string }[] }[];
      customFields: unknown[];
      customLimit: number;
    };
    const mine = res.schemas.find((s) => s.code === CODE)!;
    expect(mine).toMatchObject({ version: 3, fields: [{ key: 'title' }] });
    expect(res.customFields).toEqual([]);
    expect(res.customLimit).toBe(FIELD_LIMITS.customPerProduct);
  });

  it('a product without an access, with a closed access or unknown is 404; a bad code is 400', async () => {
    for (const p of ['culture', 'sport', 'nope']) {
      const res = await k.call('GET', url(p), 'admin');
      expect(res.statusCode, p).toBe(404);
      expect(errCode(res)).toBe('product_not_available');
    }
    expect((await k.call('GET', url('a%20b'), 'admin')).statusCode).toBe(400);
  });
});

describe('own fields: the change rule', () => {
  afterAll(async () => {
    await k.db.customField.deleteMany({ where: both() });
  });
  it('the type of an existing own field cannot change, even when confirmed', async () => {
    expect((await put('education', [own('x_t')])).statusCode).toBe(200);
    const res = await put('education', [own('x_t', { type: 'number' })]);
    expect(res.statusCode).toBe(400);
    expect(errCode(res)).toBe('schema_change_forbidden');
    expect((res.json() as { error: { details: unknown } }).error.details).toEqual([
      { key: 'x_t', code: 'type_change_forbidden' },
    ]);
    const read = (await k.call('GET', url('education'), 'admin')).json() as {
      customFields: { key: string; type: string }[];
    };
    expect(read.customFields).toMatchObject([{ key: 'x_t', type: 'text' }]);
  });
  it('removing a field or tightening a limit needs a confirmation, then goes through', async () => {
    expect((await put('education', [own('x_t', { maxLength: 100 })])).statusCode).toBe(200);
    const tight = await put('education', [own('x_t', { maxLength: 10 })], 'admin', false);
    expect(tight.statusCode).toBe(409);
    expect(errCode(tight)).toBe('schema_warnings');
    const gone = await put('education', [], 'admin', false);
    expect(gone.statusCode).toBe(409);
    expect(await k.db.customField.count({ where: { organizationId: k.ids.org } })).toBe(1);
    expect((await put('education', [], 'admin', true)).statusCode).toBe(200);
    expect(await k.db.customField.count({ where: { organizationId: k.ids.org } })).toBe(0);
  });
  it('a damaged stored definition is skipped when reading, never served', async () => {
    await k.db.customField.create({
      data: {
        organizationId: k.ids.org,
        productCode: 'education',
        key: 'x_bad',
        definition: { key: 'x_bad', type: 'nope' },
        sortOrder: 0,
      },
    });
    const read = (await k.call('GET', url('education'), 'admin')).json() as {
      customFields: unknown[];
    };
    expect(read.customFields).toEqual([]);
    await k.db.customField.deleteMany({ where: both() });
  });
});

describe('own fields', () => {
  it('only the administrator writes: editor and viewer 403, anonymous 401', async () => {
    expect((await put('education', [own('x_a')], 'editor')).statusCode).toBe(403);
    expect((await put('education', [own('x_a')], 'viewer')).statusCode).toBe(403);
    expect(
      (await k.call('PUT', `${url('education')}/custom-fields`, undefined, { fields: [] }))
        .statusCode,
    ).toBe(401);
  });

  it('replaces the list, keeps the order and reads it back', async () => {
    const res = await put('education', [own('x_second'), own('x_first', { type: 'number' })]);
    expect(res.statusCode).toBe(200);
    const read = (await k.call('GET', url('education'), 'editor')).json() as {
      customFields: { key: string; type: string }[];
    };
    expect(read.customFields.map((f) => f.key)).toEqual(['x_second', 'x_first']);
    expect((await put('education', [own('x_only')])).statusCode).toBe(200);
    const again = (await k.call('GET', url('education'), 'editor')).json() as {
      customFields: { key: string }[];
    };
    expect(again.customFields.map((f) => f.key)).toEqual(['x_only']);
    expect(await k.db.customField.count({ where: { organizationId: k.ids.org } })).toBe(1);
    expect((await put('education', [])).statusCode).toBe(200);
    expect(await k.db.customField.count({ where: { organizationId: k.ids.org } })).toBe(0);
  });

  it('refuses a platform key, a required field, a duplicate, too many and anything extra', async () => {
    const many = Array.from({ length: FIELD_LIMITS.customPerProduct + 1 }, (_v, i) =>
      own(`x_${i}a`),
    );
    const bad: unknown[][] = [
      [own('title')],
      [own('x_a', { required: true })],
      [own('x_a'), own('x_a')],
      [own('__proto__')],
      [own('x_a', { type: 'time', maxLength: 3 })],
      [own('x_a', { extra: 1 })],
      many,
    ];
    for (const fields of bad) {
      expect((await put('education', fields)).statusCode, JSON.stringify(fields).slice(0, 50)).toBe(
        400,
      );
    }
    expect(
      (await k.call('PUT', `${url('education')}/custom-fields`, 'admin', { fields: [], extra: 1 }))
        .statusCode,
    ).toBe(400);
    expect(await k.db.customField.count({ where: { organizationId: k.ids.org } })).toBe(0);
  });

  it('is refused for a product without an access', async () => {
    expect(errCode(await put('culture', [own('x_a')]))).toBe('product_not_available');
    expect(errCode(await put('sport', [own('x_a')]))).toBe('product_not_available');
  });

  it("never touches another clinic's fields, and its own are invisible there", async () => {
    await put('education', [own('x_mine')]);
    const other = await k.call('GET', url('education'), 'other');
    expect((other.json() as { customFields: unknown[] }).customFields).toEqual([]);
    expect((await put('education', [own('x_theirs')], 'other')).statusCode).toBe(200);
    const mine = (await k.call('GET', url('education'), 'admin')).json() as {
      customFields: { key: string }[];
    };
    expect(mine.customFields.map((f) => f.key)).toEqual(['x_mine']);
    const theirs = (await k.call('GET', url('education'), 'other')).json() as {
      customFields: { key: string }[];
    };
    expect(theirs.customFields.map((f) => f.key)).toEqual(['x_theirs']);
    await put('education', []);
    expect(await k.db.customField.count({ where: { organizationId: k.ids.other } })).toBe(1);
  });

  it('is journalled with the keys and types, and a clinic delete removes the rows', async () => {
    await put('education', [own('x_logged', { type: 'date' })]);
    const rows = await k.db.auditLog.findMany({
      where: { organizationId: k.ids.org, action: 'customfields.replace' },
    });
    // Other tests of the file write rows with the same action: look for the row of this call.
    const mine = rows.filter((r) =>
      JSON.stringify(r.details ?? r.after ?? {}).includes('x_logged:date'),
    );
    expect(mine).toHaveLength(1);
    const org = await k.db.organization.create({ data: { name: 'fsc cascade' } });
    await k.db.customField.create({
      data: {
        organizationId: org.id,
        productCode: 'education',
        key: 'x_gone',
        definition: own('x_gone'),
      },
    });
    await k.db.organization.delete({ where: { id: org.id } });
    expect(await k.db.customField.count({ where: { organizationId: org.id } })).toBe(0);
  });

  it('the database refuses a key that does not match the definition', async () => {
    await expect(
      k.db.customField.create({
        data: {
          organizationId: k.ids.org,
          productCode: 'education',
          key: 'x_one',
          definition: own('x_two'),
        },
      }),
    ).rejects.toThrow();
  });
});

describe('policies', () => {
  it('a support session may read but not change the own fields', () => {
    expect(supportVerdict('PUT', '/api/field-schemas/:productCode/custom-fields')).toBe(
      'forbidden',
    );
    expect(supportVerdict('GET', '/api/field-schemas/:productCode')).toBe('allowed');
  });
  it('a suspended clinic keeps reading and loses writing (the read-only mode)', () => {
    expect(READ_ONLY_EXEMPT.has('PUT /api/field-schemas/:productCode/custom-fields')).toBe(false);
  });
});

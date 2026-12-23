import { describe, expect, it } from 'vitest';
import {
  customFieldSchema,
  customFieldsInputSchema,
  diffSchemas,
  fieldSchemaDocSchema,
  FIELD_LIMITS,
} from './schema.js';
import { sample } from './fixtures.js';

const f = (over: Record<string, unknown> = {}) => ({
  key: 'a',
  type: 'text',
  label: { uk: 'А', en: 'A' },
  ...over,
});
const doc = (...fields: unknown[]) => ({ v: 1, fields });
const bad = (d: unknown) => fieldSchemaDocSchema.safeParse(d).success === false;

describe('schema document', () => {
  it('fills the defaults of a minimal field', () => {
    const d = fieldSchemaDocSchema.parse(doc(f()));
    expect(d.fields[0]).toMatchObject({
      required: false,
      showOnBoard: false,
      showInTable: true,
      hint: { uk: '', en: '' },
    });
  });

  it('accepts an empty schema and refuses a wrong version', () => {
    expect(fieldSchemaDocSchema.safeParse(doc()).success).toBe(true);
    expect(bad({ v: 2, fields: [] })).toBe(true);
  });

  it('refuses duplicate keys, reserved keys, the custom prefix and bad key shapes', () => {
    expect(bad(doc(f(), f()))).toBe(true);
    for (const key of ['id', 'constructor', 'prototype', 'organizationid', 'x_mine']) {
      expect(bad(doc(f({ key })))).toBe(true);
    }
    for (const key of ['__proto__', 'A', '1a', 'a-b', 'a b', '', 'a'.repeat(33), 'ключ']) {
      expect(bad(doc(f({ key })))).toBe(true);
    }
    expect(bad(doc(f({ key: 'a'.repeat(32) })))).toBe(false);
  });

  it('enforces the limit of 40 fields', () => {
    const many = (n: number) => doc(...Array.from({ length: n }, (_v, i) => f({ key: `k${i}` })));
    expect(bad(many(FIELD_LIMITS.fields))).toBe(false);
    expect(bad(many(FIELD_LIMITS.fields + 1))).toBe(true);
  });

  it('refuses unknown properties anywhere (strict)', () => {
    expect(bad({ ...doc(f()), extra: 1 })).toBe(true);
    expect(bad(doc(f({ extra: 1 })))).toBe(true);
    expect(bad(doc(f({ label: { uk: 'А', en: 'A', de: 'A' } })))).toBe(true);
  });

  it('refuses limits that do not belong to the type', () => {
    expect(bad(doc(f({ type: 'time', maxLength: 5 })))).toBe(true);
    expect(bad(doc(f({ type: 'text', min: 1 })))).toBe(true);
    expect(
      bad(doc(f({ type: 'text', options: [{ value: 'a', label: { uk: 'a', en: 'a' } }] }))),
    ).toBe(true);
    expect(bad(doc(f({ type: 'number', decimals: 5 })))).toBe(true);
  });

  it('checks ranges, options and text of labels', () => {
    expect(bad(doc(f({ minLength: 5, maxLength: 3 })))).toBe(true);
    expect(bad(doc(f({ type: 'number', min: 5, max: 1 })))).toBe(true);
    expect(bad(doc(f({ type: 'number', max: 1e12 })))).toBe(true);
    expect(bad(doc(f({ type: 'select' })))).toBe(true);
    const o = { value: 'a', label: { uk: 'a', en: 'a' } };
    expect(bad(doc(f({ type: 'select', options: [o, o] })))).toBe(true);
    expect(bad(doc(f({ type: 'select', options: [{ ...o, value: 'A B' }] })))).toBe(true);
    expect(
      bad(
        doc(
          f({
            type: 'select',
            options: Array.from({ length: 51 }, (_v, i) => ({ ...o, value: `v${i}` })),
          }),
        ),
      ),
    ).toBe(true);
    expect(bad(doc(f({ label: { uk: '', en: 'A' } })))).toBe(true);
    expect(bad(doc(f({ label: { uk: 'x'.repeat(81), en: 'A' } })))).toBe(true);
    expect(bad(doc(f({ label: { uk: 'a\u202Eb', en: 'A' } })))).toBe(true);
    expect(bad(doc(f({ hint: { uk: 'x'.repeat(201), en: '' } })))).toBe(true);
  });
});

describe('own fields', () => {
  const c = (over: Record<string, unknown> = {}) => f({ key: 'x_note', ...over });
  it('need the x_ prefix and are never required', () => {
    expect(customFieldSchema.safeParse(c()).success).toBe(true);
    expect(customFieldSchema.safeParse(f({ key: 'note' })).success).toBe(false);
    expect(customFieldSchema.safeParse(c({ required: true })).success).toBe(false);
    expect(customFieldSchema.parse(c()).required).toBe(false);
  });
  it('are checked like the others and limited to ten', () => {
    expect(customFieldSchema.safeParse(c({ type: 'time', maxLength: 3 })).success).toBe(false);
    const list = (n: number) => ({
      fields: Array.from({ length: n }, (_v, i) => c({ key: `x_${i}a` })),
    });
    expect(customFieldsInputSchema.safeParse(list(10)).success).toBe(true);
    expect(customFieldsInputSchema.safeParse(list(11)).success).toBe(false);
    expect(customFieldsInputSchema.safeParse({ fields: [c(), c()] }).success).toBe(false);
    expect(customFieldsInputSchema.safeParse({ fields: [], x: 1 }).success).toBe(false);
  });
});

describe('diffSchemas', () => {
  const next = (mut: (fields: Record<string, unknown>[]) => void) => {
    const copy = JSON.parse(JSON.stringify(sample.fields)) as Record<string, unknown>[];
    mut(copy);
    return fieldSchemaDocSchema.parse(doc(...copy));
  };
  it('no change, no issue', () => {
    expect(
      diffSchemas(
        sample,
        next(() => undefined),
      ),
    ).toEqual({ errors: [], warnings: [] });
  });
  it('forbids a type change of an existing key', () => {
    const r = diffSchemas(
      sample,
      next((fs) => {
        fs[0] = { key: 'title', type: 'number', label: { uk: 'Н', en: 'T' } };
      }),
    );
    expect(r.errors).toEqual([{ key: 'title', code: 'type_change_forbidden' }]);
  });
  it('warns when a field or an option goes, a limit tightens or required turns on', () => {
    const r = diffSchemas(
      sample,
      next((fs) => {
        fs.splice(1, 1);
        fs[0]!.maxLength = 10;
        fs[4]!.options = [(fs[4]!.options as unknown[])[0]];
        fs[2]!.required = true;
      }),
    );
    expect(r.errors).toEqual([]);
    const codes = r.warnings.map((w) => `${w.key}:${w.code}`).sort();
    expect(codes).toEqual(
      [
        'room:field_removed',
        'title:limit_tightened',
        'kind:option_removed',
        'start:required_added',
      ].sort(),
    );
  });
  it('a new field and a loosened limit are free', () => {
    const r = diffSchemas(
      sample,
      next((fs) => {
        fs[0]!.maxLength = 100;
        fs.push({ key: 'extra', type: 'text', label: { uk: 'Е', en: 'E' } });
      }),
    );
    expect(r).toEqual({ errors: [], warnings: [] });
  });
  it('compares a default with an explicit equal limit as no change, both ways', () => {
    const base = fieldSchemaDocSchema.parse(
      doc(f({ key: 't' }), { key: 'n', type: 'number', label: { uk: 'Н', en: 'N' } }),
    );
    const explicit = fieldSchemaDocSchema.parse(
      doc(f({ key: 't', maxLength: FIELD_LIMITS.textDefault, minLength: 0 }), {
        key: 'n',
        type: 'number',
        label: { uk: 'Н', en: 'N' },
        min: -FIELD_LIMITS.numberAbs,
        max: FIELD_LIMITS.numberAbs,
        decimals: 0,
      }),
    );
    expect(diffSchemas(base, explicit)).toEqual({ errors: [], warnings: [] });
    expect(diffSchemas(explicit, base)).toEqual({ errors: [], warnings: [] });
    const longer = fieldSchemaDocSchema.parse(doc(f({ key: 't', maxLength: 2000 })));
    const wide = diffSchemas(longer, fieldSchemaDocSchema.parse(doc(f({ key: 't' }))));
    expect(wide.warnings).toEqual([{ key: 't', code: 'limit_tightened' }]);
    const decimals = fieldSchemaDocSchema.parse(
      doc({ key: 'n', type: 'number', label: { uk: 'Н', en: 'N' }, decimals: 2 }),
    );
    const none = fieldSchemaDocSchema.parse(
      doc({ key: 'n', type: 'number', label: { uk: 'Н', en: 'N' } }),
    );
    expect(diffSchemas(decimals, none).warnings).toEqual([{ key: 'n', code: 'limit_tightened' }]);
  });
  it('a key removed earlier cannot come back with another type (key_retired), the same type can', () => {
    const old = fieldSchemaDocSchema.parse(doc(f({ key: 'a' })));
    const empty = fieldSchemaDocSchema.parse(doc());
    const asNumber = fieldSchemaDocSchema.parse(
      doc({ key: 'a', type: 'number', label: { uk: 'А', en: 'A' } }),
    );
    expect(diffSchemas(empty, asNumber, [old, empty]).errors).toEqual([
      { key: 'a', code: 'key_retired' },
    ]);
    expect(diffSchemas(empty, old, [old, empty]).errors).toEqual([]);
    expect(diffSchemas(empty, asNumber).errors).toEqual([]);
  });
});

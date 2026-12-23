import { describe, expect, it } from 'vitest';
import { fieldSchemaDocSchema } from './schema.js';
import { sample } from './fixtures.js';
import { validateRecord } from './validate.js';

const one = (type: string, extra: Record<string, unknown> = {}, required = false) =>
  fieldSchemaDocSchema.parse({
    v: 1,
    fields: [{ key: 'f', type, label: { uk: 'Ф', en: 'F' }, required, ...extra }],
  });
const check = (schema: ReturnType<typeof one>, value: unknown) => {
  const r = validateRecord(schema, { f: value });
  return r.ok ? r.values.f : r.errors[0]!.code;
};

describe('text', () => {
  const s = one('text', { minLength: 2, maxLength: 5 });
  it('trims, normalises to NFC and counts code points', () => {
    expect(check(s, '  ab  ')).toBe('ab');
    expect(check(s, 'e\u0301e')).toBe('ée');
    expect(check(s, '😀😀😀😀😀')).toBe('😀😀😀😀😀');
    expect(check(s, '😀😀😀😀😀😀')).toBe('too_long');
  });
  it('bounds, Unicode and control characters', () => {
    expect(check(s, 'a')).toBe('too_short');
    expect(check(s, 'abcdef')).toBe('too_long');
    expect(check(s, 'Щербина')).toBe('too_long');
    expect(check(s, 'ab\u0000')).toBe('unsafe_text');
    expect(check(s, 'a\u202Eb')).toBe('unsafe_text');
    expect(check(s, 'a\nb')).toBe('unsafe_text');
    expect(check(s, 'x'.repeat(10_000))).toBe('too_long');
    expect(check(s, 5)).toBe('too_short');
    expect(check(s, true)).toBe('invalid_type');
    expect(check(s, {})).toBe('invalid_type');
  });
  it('the default maximum is 200', () => {
    const d = one('text');
    expect(check(d, 'x'.repeat(200))).toHaveLength(200);
    expect(check(d, 'x'.repeat(201))).toBe('too_long');
  });
  it('keeps formula-looking text as text', () => {
    expect(check(one('text'), '=1+1')).toBe('=1+1');
  });
});

describe('number', () => {
  const s = one('number', { min: -5, max: 10, decimals: 2 });
  it('accepts numbers and numeric text with a comma or a point', () => {
    expect(check(s, 3)).toBe(3);
    expect(check(s, '3,25')).toBe(3.25);
    expect(check(s, ' -5 ')).toBe(-5);
    expect(check(s, '10.00')).toBe(10);
  });
  it('limits', () => {
    expect(check(s, 10.01)).toBe('out_of_range');
    expect(check(s, -5.01)).toBe('out_of_range');
    expect(check(s, '1.234')).toBe('too_many_decimals');
    expect(check(one('number', { decimals: 4 }), '999999999.9999')).toBe(999999999.9999);
    expect(check(one('number', { decimals: 4 }), '999999999.99991')).toBe('too_many_decimals');
    expect(check(one('number'), 1.5)).toBe('too_many_decimals');
    expect(check(s, 'abc')).toBe('not_a_number');
    expect(check(s, '1e3')).toBe('not_a_number');
    expect(check(s, '0x10')).toBe('not_a_number');
    expect(check(s, NaN)).toBe('not_a_number');
    expect(check(s, Infinity)).toBe('not_a_number');
    expect(check(s, true)).toBe('invalid_type');
    expect(check(s, '1'.repeat(41))).toBe('not_a_number');
  });
  it('the default range is one billion', () => {
    expect(check(one('number'), 1_000_000_000)).toBe(1_000_000_000);
    expect(check(one('number'), 1_000_000_001)).toBe('out_of_range');
  });
});

describe('time and date', () => {
  it('time is HH:MM', () => {
    const s = one('time');
    expect(check(s, '8:05')).toBe('08:05');
    expect(check(s, '23:59')).toBe('23:59');
    expect(check(s, '24:00')).toBe('bad_time');
    expect(check(s, '12:60')).toBe('bad_time');
    expect(check(s, '12:5')).toBe('bad_time');
    expect(check(s, 'noon')).toBe('bad_time');
    expect(check(s, 830)).toBe('invalid_type');
  });
  it('date is a real calendar day in ISO or day.month.year', () => {
    const s = one('date');
    expect(check(s, '2026-12-28')).toBe('2026-12-28');
    expect(check(s, '1.2.2027')).toBe('2027-02-01');
    expect(check(s, '2024-02-29')).toBe('2024-02-29');
    expect(check(s, '2026-02-29')).toBe('bad_date');
    expect(check(s, '2026-13-01')).toBe('bad_date');
    expect(check(s, '1800-01-01')).toBe('bad_date');
    expect(check(s, '2026-12-28T10:00')).toBe('bad_date');
    expect(check(s, 'tomorrow')).toBe('bad_date');
  });
});

describe('select', () => {
  const s = sample;
  it('takes only a listed value', () => {
    const r = validateRecord(s, { title: 't', kind: 'lab' });
    expect(r.ok && r.values.kind).toBe('lab');
    const e = validateRecord(s, { title: 't', kind: 'seminar' });
    expect(e).toEqual({ ok: false, errors: [{ key: 'kind', code: 'not_in_options' }] });
    const c = validateRecord(s, { title: 't', kind: 'LAB' });
    expect(c.ok).toBe(false);
  });
});

describe('image and link', () => {
  for (const type of ['image', 'link']) {
    const s = one(type);
    it(`${type}: https only`, () => {
      expect(check(s, 'https://example.org/a.png?x=1')).toBe('https://example.org/a.png?x=1');
      expect(check(s, 'http://example.org')).toBe('not_https');
      expect(check(s, 'javascript:alert(1)')).toBe('not_https');
      expect(check(s, 'data:text/html;base64,AAAA')).toBe('not_https');
      expect(check(s, 'ftp://example.org')).toBe('not_https');
      expect(check(s, '//example.org')).toBe('bad_url');
      expect(check(s, 'example.org')).toBe('bad_url');
      expect(check(s, 'https://user:pw@example.org')).toBe('url_credentials');
      expect(check(s, 'https://exa mple.org')).toBe('bad_url');
      expect(check(s, 'https://example.org/\u202E')).toBe('bad_url');
      expect(check(s, 'https://')).toBe('bad_url');
      expect(check(s, `https://example.org/${'a'.repeat(500)}`)).toBe('too_long');
    });
  }
});

describe('the record', () => {
  it('returns normalised values, null for empty optional fields', () => {
    const r = validateRecord(sample, { title: ' Алгебра ', places: '12,5', site: '' });
    expect(r).toEqual({
      ok: true,
      values: {
        title: 'Алгебра',
        room: null,
        places: 12.5,
        start: null,
        day: null,
        kind: null,
        photo: null,
        site: null,
      },
    });
  });
  it('reports a missing or blank required field and every other error at once', () => {
    const r = validateRecord(sample, { title: '   ', places: 900, kind: 'x' });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.map((e) => `${e.key}:${e.code}`).sort()).toEqual([
        'kind:not_in_options',
        'places:out_of_range',
        'title:required',
      ]);
    }
  });
  it('unknown keys are errors; __proto__ and constructor change nothing', () => {
    const polluted = JSON.parse('{"title":"t","__proto__":{"evil":1},"constructor":"x"}') as object;
    const r = validateRecord(sample, polluted);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.map((e) => e.key).sort()).toEqual(['__proto__', 'constructor']);
    }
    expect(({} as Record<string, unknown>).evil).toBeUndefined();
    const ok = validateRecord(sample, { title: 't' });
    expect(ok.ok && Object.getPrototypeOf(ok.values)).toBe(Object.prototype);
  });
  it('an inherited property is not a value', () => {
    const inherited = Object.create({ title: 'from the prototype' }) as object;
    const r = validateRecord(sample, inherited);
    expect(r.ok).toBe(false);
  });
  it('refuses a body that is not an object', () => {
    for (const v of [null, 'x', 3, [], undefined]) {
      expect(validateRecord(sample, v)).toEqual({
        ok: false,
        errors: [{ key: '', code: 'invalid_type' }],
      });
    }
  });
});

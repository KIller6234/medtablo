import { describe, expect, it } from 'vitest';
import { FIELD_LIMITS, fieldSchemaDocSchema } from '@medtablo/shared';
import { fromDoc, move, newField, parseDraft, toDocInput, type DraftField } from './draft.js';

const doc = fieldSchemaDocSchema.parse({
  v: 1,
  fields: [
    {
      key: 'title',
      type: 'text',
      label: { uk: 'Назва', en: 'Title' },
      required: true,
      maxLength: 20,
    },
    {
      key: 'kind',
      type: 'select',
      label: { uk: 'Вид', en: 'Kind' },
      options: [{ value: 'a', label: { uk: 'А', en: 'A' } }],
    },
    { key: 'seats', type: 'number', label: { uk: 'Місць', en: 'Seats' }, min: 0, decimals: 1 },
  ],
});

describe('draft', () => {
  it('round-trips a document', () => {
    const r = parseDraft(fromDoc(doc));
    expect(r).toEqual({ ok: true, doc });
  });

  it('drops limits that do not belong to the type', () => {
    const fields = fromDoc(doc);
    fields[0] = { ...fields[0]!, type: 'link', min: '5', options: 'a | b | c' };
    const r = parseDraft(fields);
    expect(r.ok).toBe(true);
    const first = (toDocInput(fields) as { fields: object[] }).fields[0]!;
    expect(Object.keys(first)).not.toContain('min');
    expect(Object.keys(first)).not.toContain('options');
  });

  it('reports problems by field and property', () => {
    const fields: DraftField[] = fromDoc(doc);
    fields[0] = { ...fields[0]!, labelUk: '', key: 'Bad Key' };
    fields[1] = { ...fields[1]!, key: 'seats' };
    fields[2] = { ...fields[2]!, min: '9', max: '1' };
    const r = parseDraft(fields);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      const has = (index: number, code: string) =>
        r.problems.some((p) => p.index === index && p.code === code);
      expect(has(0, 'key')).toBe(true);
      expect(has(0, 'label')).toBe(true);
      expect(has(2, 'key_duplicate')).toBe(true);
      expect(has(2, 'range_inverted')).toBe(true);
    }
  });

  it('a select without options and a text that is not a number are problems', () => {
    const fields = fromDoc(doc);
    fields[1] = { ...fields[1]!, options: '' };
    fields[2] = { ...fields[2]!, max: 'abc' };
    const r = parseDraft(fields);
    expect(r.ok).toBe(false);
  });

  it('parses options with and without an English label', () => {
    const fields = fromDoc(doc);
    fields[1] = { ...fields[1]!, options: 'x | Ікс\ny | Ігрек | Y\n\n' };
    const r = parseDraft(fields);
    expect(r.ok && r.doc.fields[1]!.options).toEqual([
      { value: 'x', label: { uk: 'Ікс', en: 'Ікс' } },
      { value: 'y', label: { uk: 'Ігрек', en: 'Y' } },
    ]);
  });

  it('refuses more fields than the limit without throwing', () => {
    const many = Array.from({ length: FIELD_LIMITS.fields + 1 }, () => newField([]));
    expect(parseDraft(many).ok).toBe(false);
  });

  it('a new field gets a free key and is not marked saved', () => {
    const f = newField(fromDoc(doc));
    expect(f.key).toBe('field_4');
    expect(f.saved).toBe(false);
    expect(newField([{ ...f, key: 'field_1' }]).key).toBe('field_2');
  });

  it('moves a row by one and stays put at the edges', () => {
    expect(move([1, 2, 3], 1, -1)).toEqual([2, 1, 3]);
    expect(move([1, 2, 3], 1, 1)).toEqual([1, 3, 2]);
    expect(move([1, 2, 3], 0, -1)).toEqual([1, 2, 3]);
    expect(move([1, 2, 3], 2, 1)).toEqual([1, 2, 3]);
  });
});

import { describe, expect, it } from 'vitest';
import { validateImportRow } from './validate.js';

const row = (over: Record<string, unknown> = {}) => ({
  row: 5,
  spec: 'Терапевт',
  name: 'Іваненко Іван',
  cabinet: '5',
  floor: null,
  hours: ['8:00 - 14:00', '', '', '', ''],
  note: '',
  isOff: null,
  ...over,
});

describe('validateImportRow', () => {
  it('normalises hours and returns clean fields', () => {
    const r = validateImportRow(row());
    expect(r).toEqual({
      ok: true,
      value: {
        spec: 'Терапевт',
        name: 'Іваненко Іван',
        cabinet: '5',
        hours: ['08:00–14:00', '', '', '', ''],
        note: '',
      },
    });
  });

  it('names the weekday of bad hours', () => {
    const r = validateImportRow(row({ hours: ['', '8-14', '', '', ''] }));
    expect(r).toMatchObject({
      ok: false,
      issues: [{ row: 5, code: 'hours_invalid', field: 'hours' }],
    });
    expect(!r.ok && r.issues[0]!.message).toBe(
      'Рядок 5: Вт: години мають вигляд ГГ:ХХ–ГГ:ХХ, наприклад 08:00–14:00',
    );
  });

  it('never echoes the bad hours value (bidi / control characters)', () => {
    const r = validateImportRow(row({ hours: ['‮8\u0000-14', '', '', '', ''] }));
    const text = JSON.stringify(!r.ok && r.issues);
    expect(text).not.toContain('‮');
    expect(text).not.toContain('\\u0000');
    expect(text).not.toContain('8-14');
  });

  it.each([
    ['spec', { spec: '' }, 'spec_missing'],
    ['name', { name: ' ' }, 'name_missing'],
    ['bidi in name', { name: 'А‮Б' }, 'field_invalid'],
    ['control char', { spec: 'Т\u0000' }, 'field_invalid'],
    ['zero-width', { note: 'a​b' }, 'field_invalid'],
    ['long note', { note: 'н'.repeat(201) }, 'field_invalid'],
    ['long cabinet', { cabinet: '1'.repeat(17) }, 'field_invalid'],
  ])('%s -> %s', (_n, over, code) => {
    const r = validateImportRow(row(over));
    expect(r.ok).toBe(false);
    expect(!r.ok && r.issues.map((i) => i.code)).toContain(code);
  });

  it('does not echo cell text of unsafe values in messages', () => {
    const r = validateImportRow(row({ name: 'Секрет‮' }));
    expect(JSON.stringify(r)).not.toContain('Секрет');
  });
});

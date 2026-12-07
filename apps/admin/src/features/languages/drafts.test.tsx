// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  countFields,
  diffRows,
  diffStrings,
  dropSentRows,
  dropSentStrings,
  normText,
  useRowDrafts,
} from './drafts.js';

describe('normText', () => {
  it('trims, applies NFC and turns CRLF into LF', () => {
    expect(normText('  Café  ')).toBe('Café');
    expect(normText('a\r\nb\rc')).toBe('a\nb\nc');
  });
});

describe('diffStrings', () => {
  const current = (k: string) => ({ doctor: 'Arzt', name: '' })[k] ?? '';
  it('keeps only keys whose normalised text differs from the stored one', () => {
    const drafts = new Map([
      ['doctor', '  Arzt '], // same after trim: not a change
      ['name', 'Name'],
      ['cab', ''], // blank equal to blank: not a change
    ]);
    expect(diffStrings(drafts, current)).toEqual({ name: 'Name' });
  });
  it('a blank over a stored text is a change (removes the translation)', () => {
    expect(diffStrings(new Map([['doctor', ' ']]), current)).toEqual({ doctor: '' });
  });
  it('a draft typed back to the stored value disappears from the diff', () => {
    expect(diffStrings(new Map([['doctor', 'Arzt']]), current)).toEqual({});
  });
});

describe('diffRows', () => {
  const rows = [
    { id: 'a', own: { spec: 'Therapeut', name: undefined } },
    { id: 'b', own: {} },
  ];
  it('sends only changed fields of changed rows', () => {
    const drafts = new Map<string, Partial<Record<'spec' | 'name' | 'note', string>>>([
      ['a', { spec: 'Therapeut', name: 'Ivanenko' }],
      ['b', { spec: '' }],
    ]);
    const out = diffRows(rows, drafts, ['spec', 'name', 'note']);
    expect(out).toEqual([{ id: 'a', name: 'Ivanenko' }]);
    expect(countFields(out)).toBe(1);
  });
  it('ignores a draft of a row that no longer exists', () => {
    expect(diffRows(rows, new Map([['gone', { spec: 'x' }]]), ['spec'])).toEqual([]);
  });
  it('blank over a translation deletes it', () => {
    expect(diffRows(rows, new Map([['a', { spec: '' }]]), ['spec'])).toEqual([
      { id: 'a', spec: '' },
    ]);
  });
});

describe('useRowDrafts.fillDrafts (seam of task 4.4)', () => {
  const rows = [
    { id: 'a', own: { name: 'Already' } },
    { id: 'b', own: {} },
    { id: 'c', own: {} },
  ];
  it('fills only empty fields by default and reports filled/skipped; saves nothing', () => {
    const { result } = renderHook(() => useRowDrafts<'name'>(rows));
    let r!: ReturnType<typeof result.current.fillDrafts>;
    act(() => {
      r = result.current.fillDrafts({ a: { name: 'X' }, b: { name: 'Y' }, nope: { name: 'Z' } });
    });
    expect(r).toEqual({ filled: 1, skipped: 1 });
    expect(diffRows(rows, result.current.drafts, ['name'])).toEqual([{ id: 'b', name: 'Y' }]);
  });
  it('overwrite replaces the existing text too', () => {
    const { result } = renderHook(() => useRowDrafts<'name'>(rows));
    act(() => {
      result.current.fillDrafts({ a: { name: 'X' } }, { overwrite: true });
    });
    expect(diffRows(rows, result.current.drafts, ['name'])).toEqual([{ id: 'a', name: 'X' }]);
  });
  it('does not overwrite what the user has typed into a draft', () => {
    const { result } = renderHook(() => useRowDrafts<'name'>(rows));
    act(() => result.current.setField('b', 'name', 'typed'));
    let r!: ReturnType<typeof result.current.fillDrafts>;
    act(() => {
      r = result.current.fillDrafts({ b: { name: 'auto' }, c: { name: 'auto' } });
    });
    expect(r).toEqual({ filled: 1, skipped: 1 });
    expect(result.current.drafts.get('b')?.name).toBe('typed');
  });
  it('ignores blank suggestions', () => {
    const { result } = renderHook(() => useRowDrafts<'name'>(rows));
    let r!: ReturnType<typeof result.current.fillDrafts>;
    act(() => {
      r = result.current.fillDrafts({ b: { name: '  ' } });
    });
    expect(r).toEqual({ filled: 0, skipped: 0 });
  });
});

describe('diffStrings with a fallback (built-in languages)', () => {
  const current = (k: string) => ({ doctor: 'Doctor', name: 'Physician' })[k] ?? '';
  const fallback = (k: string) => ({ doctor: 'Doctor', name: 'Name' })[k] ?? '';
  it('blank equal to the default is no change; blank over an override sends ""', () => {
    expect(diffStrings(new Map([['doctor', '']]), current, fallback)).toEqual({});
    expect(diffStrings(new Map([['name', ' ']]), current, fallback)).toEqual({ name: '' });
  });
});

describe('dropSent (keystrokes typed during the save survive)', () => {
  it('strings: drops only drafts still equal to what was sent', () => {
    const drafts = new Map([
      ['a', ' x '],
      ['b', 'y2'],
      ['c', 'z'],
    ]);
    expect([...dropSentStrings(drafts, { a: 'x', b: 'y' })]).toEqual([
      ['b', 'y2'],
      ['c', 'z'],
    ]);
  });
  it('rows: per field; a row without fields left disappears', () => {
    const drafts = new Map<string, Partial<Record<'spec' | 'name', string>>>([
      ['r1', { spec: 'S', name: 'N2' }],
      ['r2', { spec: 'T' }],
    ]);
    const next = dropSentRows(drafts, [
      { id: 'r1', spec: 'S', name: 'N' },
      { id: 'r2', spec: 'T' },
    ]);
    expect([...next]).toEqual([['r1', { name: 'N2' }]]);
  });
});

describe('fillDrafts guards', () => {
  it('skips a field with an empty Ukrainian base and is a no-op without the right to edit', () => {
    const rows = [{ id: 'a', own: {}, base: { name: 'Іван', note: '' } }];
    const { result } = renderHook(() => useRowDrafts<'name' | 'note'>(rows));
    let r!: ReturnType<typeof result.current.fillDrafts>;
    act(() => {
      r = result.current.fillDrafts({ a: { name: 'Ivan', note: 'N' } });
    });
    expect(r).toEqual({ filled: 1, skipped: 0 });
    const ro = renderHook(() => useRowDrafts<'name'>(rows, false));
    act(() => {
      r = ro.result.current.fillDrafts({ a: { name: 'Ivan' } });
    });
    expect(r).toEqual({ filled: 0, skipped: 0 });
    expect(ro.result.current.drafts.size).toBe(0);
  });
});

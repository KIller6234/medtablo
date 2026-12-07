import { describe, expect, it } from 'vitest';
import { cleanCallText, extractCalls, normalizeCabinet, readPath } from './normalize.js';

const S = { listField: '', ticketField: 'ticket', cabinetField: 'cabinet' };

describe('normalizeCabinet', () => {
  it.each([
    ['12', '12'],
    [' Каб. 12 ', '12'],
    ['КАБІНЕТ №12', '12'],
    ['каб12', '12'],
    ['cab. 5', '5'],
    ['12А', '12а'],
    ['Кабіне', 'кабіне'],
    ['№ 7', '7'],
    ['12А', '12а'],
    ['12A', '12а'], // Latin A
    ['12-А', '12а'],
    ['12 a', '12а'],
    ['К-5', 'к-5'],
    ['', ''],
    ['№', ''],
    ['Каб.', ''],
  ])('%j -> %j', (a, b) => expect(normalizeCabinet(a)).toBe(b));
});

describe('cleanCallText', () => {
  it('accepts strings and finite numbers only', () => {
    expect(cleanCallText('A-15')).toBe('A-15');
    expect(cleanCallText(15)).toBe('15');
    for (const bad of [null, undefined, true, {}, [], NaN, Infinity, '', '   ', '\u0000​'])
      expect(cleanCallText(bad), String(bad)).toBeNull();
  });
  it('strips control, bidi and zero-width characters and collapses spaces', () => {
    expect(cleanCallText('A\u0000‮1​ 5\n\t6')).toBe('A 1 5 6');
  });
  it('strips stacked combining marks', () => {
    expect(cleanCallText('Q' + '\u0301'.repeat(17))).toBe('Q');
    expect(cleanCallText('й')).toBe('й');
  });
  it('caps the length by code points and keeps markup as plain text', () => {
    expect(cleanCallText('x'.repeat(10_000))).toHaveLength(20);
    expect(Array.from(cleanCallText('😀'.repeat(50))!)).toHaveLength(20);
    expect(cleanCallText('<img src=x onerror=alert(1)>')).toBe('<img src=x onerror=a');
  });
});

describe('readPath', () => {
  it('reads dotted paths and array indexes', () => {
    expect(readPath({ a: { b: [{ c: 5 }] } }, ['a', 'b', '0', 'c'])).toBe(5);
    expect(readPath({ a: 1 }, ['a', 'b'])).toBeUndefined();
    expect(readPath(null, ['a'])).toBeUndefined();
  });
  it('never walks the prototype chain', () => {
    expect(readPath({}, ['__proto__'])).toBeUndefined();
    expect(readPath({}, ['constructor', 'name'])).toBeUndefined();
    expect(readPath({ a: 1 }, ['toString'])).toBeUndefined();
    expect(readPath('abc', ['length'])).toBeUndefined();
    expect(readPath([1, 2], ['length'])).toBeUndefined();
  });
});

describe('extractCalls', () => {
  it('root array', () => {
    const r = extractCalls(
      [
        { ticket: 'A1', cabinet: '3' },
        { ticket: 'A2', cabinet: 'каб. 4' },
      ],
      S,
    );
    expect(r).toMatchObject({
      ok: true,
      rawCount: 2,
      skipped: 0,
      calls: [
        { ticket: 'A1', cabinet: '3' },
        { ticket: 'A2', cabinet: 'каб. 4' },
      ],
      fieldsSeen: ['ticket', 'cabinet'],
    });
  });
  it('nested list and nested fields, numbers coerced', () => {
    const r = extractCalls(
      { data: { calls: [{ t: { n: 7 }, room: 12 }] } },
      { listField: 'data.calls', ticketField: 't.n', cabinetField: 'room' },
    );
    expect(r).toMatchObject({ ok: true, calls: [{ ticket: '7', cabinet: '12' }] });
  });
  it('reports a missing or non-array list', () => {
    expect(extractCalls({ x: 1 }, { ...S, listField: 'data' })).toEqual({
      ok: false,
      reason: 'list_missing',
    });
    expect(extractCalls({ data: 'x' }, { ...S, listField: 'data' })).toEqual({
      ok: false,
      reason: 'not_a_list',
    });
    expect(extractCalls('text', S)).toEqual({ ok: false, reason: 'not_a_list' });
    expect(extractCalls(null, S)).toEqual({ ok: false, reason: 'not_a_list' });
  });
  it('an empty list is a valid answer', () => {
    expect(extractCalls([], S)).toMatchObject({ ok: true, calls: [], rawCount: 0 });
  });
  it('rejects unsafe paths', () => {
    for (const p of ['__proto__', 'a.__proto__.b', 'constructor.prototype', 'a..b', '.a', 'a b']) {
      expect(extractCalls([{}], { ...S, ticketField: p }), p).toEqual({
        ok: false,
        reason: 'bad_path',
      });
    }
    expect(extractCalls([{}], { ...S, ticketField: '' })).toEqual({
      ok: false,
      reason: 'bad_path',
    });
  });
  it('a hostile answer cannot pollute prototypes or read inherited values', () => {
    const evil = JSON.parse('[{"ticket":"1","cabinet":"2","__proto__":{"polluted":true}}]');
    extractCalls(evil, S);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    const inherited = extractCalls([Object.create({ ticket: 'inherited', cabinet: '1' })], S);
    expect(inherited).toMatchObject({ ok: true, calls: [], skipped: 1 });
  });
  it('drops a call whose cabinet normalises to nothing (it could match everything)', () => {
    const r = extractCalls(
      [
        { ticket: 'A1', cabinet: '№' },
        { ticket: 'A2', cabinet: 'Каб.' },
        { ticket: 'A3', cabinet: '3' },
      ],
      S,
    );
    expect(r).toMatchObject({ ok: true, skipped: 2 });
    if (r.ok) expect(r.calls).toEqual([{ ticket: 'A3', cabinet: '3' }]);
  });
  it('skips bad items, keeps the good ones, removes duplicates', () => {
    const r = extractCalls(
      [
        null,
        5,
        [],
        { ticket: 'A1' },
        { ticket: {}, cabinet: '1' },
        { ticket: 'A1', cabinet: '1' },
        { ticket: 'A1', cabinet: '1' },
        { ticket: 'A2', cabinet: '2' },
      ],
      S,
    );
    expect(r).toMatchObject({ ok: true, rawCount: 8, skipped: 6 });
    if (r.ok) expect(r.calls.map((c) => c.ticket)).toEqual(['A1', 'A2']);
  });
  it('caps huge arrays: 20 calls out, 1000 items read', () => {
    const big = Array.from({ length: 100_000 }, (_, i) => ({ ticket: `T${i}`, cabinet: '1' }));
    const r = extractCalls(big, S);
    expect(r.ok && r.calls).toHaveLength(20);
    expect(r.ok && r.rawCount).toBe(1000);
  });
  it('XSS strings stay inert plain text of bounded length', () => {
    const r = extractCalls(
      [{ ticket: '<script>alert(1)</script>'.repeat(5), cabinet: '"><svg/onload=1>' }],
      S,
    );
    expect(r.ok && r.calls[0]!.ticket.length).toBeLessThanOrEqual(20);
  });
});

// Mutation survivors: read-time guard against prototype pollution, independent of the write-time one.
import { describe, expect, it } from 'vitest';
import { extractCalls, readPath } from './normalize.js';

describe('readPath refuses forbidden segments at READ time', () => {
  // JSON.parse makes "__proto__" an OWN property, so `hasOwnProperty` alone would let it through.
  const evil = JSON.parse(
    '{"__proto__":{"ticket":"P","cabinet":"1"},"constructor":{"x":1},"a":{"prototype":2}}',
  );
  it.each([[['__proto__']], [['__proto__', 'ticket']], [['constructor']], [['a', 'prototype']]])(
    '%j -> undefined',
    (p) => expect(readPath(evil, p)).toBeUndefined(),
  );
  it('a stored (hand-edited) setting with such a path cannot reach the data: bad_path', () => {
    const r = extractCalls(JSON.parse('{"__proto__":[{"ticket":"A","cabinet":"1"}]}'), {
      listField: '__proto__',
      ticketField: 'ticket',
      cabinetField: 'cabinet',
    });
    expect(r).toEqual({ ok: false, reason: 'bad_path' });
  });
});

import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/errors.js';
import { BIG_PAYLOAD_BYTES, describeSaveError, payloadBytes } from './saveError.js';

const api = (status: number, code: string, extra: { details?: unknown; retry?: number } = {}) =>
  new ApiError(status, code, 'сервер', extra.details, extra.retry);

describe('describeSaveError', () => {
  it('409 write_conflict: reload and repeat', () => {
    const p = describeSaveError(api(409, 'write_conflict'));
    expect(p.kind).toBe('conflict');
    expect(p.message).toBe('Дані змінив інший користувач: оновіть і повторіть.');
  });
  it('a different 409 is not a conflict', () => {
    expect(describeSaveError(api(409, 'language_required')).kind).toBe('other');
  });
  it('429 uses Retry-After and is NOT an unauthorized/logout case', () => {
    const p = describeSaveError(api(429, 'too_many_requests', { retry: 42 }));
    expect(p.kind).toBe('rateLimited');
    expect(p.message).toBe('Забагато запитів, повторіть через 42 с.');
    expect(p.retryAfter).toBe(42);
  });
  it('429 without the header still gives a sentence', () => {
    expect(describeSaveError(api(429, 'x')).message).toContain('за хвилину');
  });
  it('413 is a friendly "too large" message', () => {
    const p = describeSaveError(api(413, 'payload_too_large'));
    expect(p.kind).toBe('tooLarge');
    expect(p.message).toContain('частинами');
  });
  it('a socket error on a big upload reads as a size problem, on a small one as a lost connection', () => {
    const net = new ApiError(0, 'network', 'x');
    expect(describeSaveError(net, { payloadBytes: BIG_PAYLOAD_BYTES + 1 }).kind).toBe('tooLarge');
    const small = describeSaveError(net, { payloadBytes: 100 });
    expect(small.kind).toBe('network');
    expect(small.message).toContain('чернетці');
  });
  it('403 says the role has no rights; 401 defers to the shared logout flow', () => {
    expect(describeSaveError(api(403, 'forbidden')).kind).toBe('forbidden');
    expect(describeSaveError(api(401, 'unauthorized')).kind).toBe('unauthorized');
  });
  it('invalid_strings carries the rows', () => {
    const p = describeSaveError(
      api(400, 'invalid_strings', { details: [{ key: 'day1', reason: 'too_long' }] }),
    );
    expect(p.kind).toBe('invalidStrings');
    expect(p.rows).toEqual([{ key: 'day1', reason: 'too_long' }]);
  });
  it('invalid_strings with unusable details has no rows (the message still shows)', () => {
    const p = describeSaveError(api(400, 'invalid_strings', { details: 'oops' }));
    expect(p.rows).toBeUndefined();
  });
  it('anything else shows the server message; a non-API error shows the generic one', () => {
    expect(describeSaveError(api(500, 'internal_error')).message).toBe('сервер');
    expect(describeSaveError(new Error('x')).message).toBe('Щось пішло не так. Спробуйте ще раз.');
  });
  it('a 502/503/504 on a large body is a size problem; on a small one it is not', () => {
    for (const status of [502, 503, 504]) {
      const e = new ApiError(status, 'unknown', 'x');
      expect(describeSaveError(e, { payloadBytes: BIG_PAYLOAD_BYTES + 1 }).kind).toBe('tooLarge');
      expect(describeSaveError(e, { payloadBytes: 10 }).kind).toBe('other');
    }
  });
  it('payloadBytes counts UTF-8 bytes', () => {
    expect(payloadBytes({ a: 'ї' })).toBe(new TextEncoder().encode('{"a":"ї"}').length);
    expect(payloadBytes({ a: 'ї' })).toBeGreaterThan(JSON.stringify({ a: 'ї' }).length);
  });
});

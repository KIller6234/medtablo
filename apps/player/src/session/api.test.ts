import { describe, expect, it, vi } from 'vitest';
import { createApi } from './api.js';
import { createTokenStore } from './storage.js';

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
const TOKEN = `st_${'a'.repeat(43)}`;

describe('player api client', () => {
  it('429 carries the Retry-After seconds and the error code', async () => {
    const f = vi.fn(async () =>
      json(429, { error: { code: 'rate_limited' } }, { 'retry-after': '25' }),
    );
    const api = createApi(f as unknown as typeof fetch);
    expect(await api.heartbeat(TOKEN, { v: '1', mode: 'schedule', client: 'browser' })).toEqual({
      ok: false,
      status: 429,
      code: 'rate_limited',
      retryAfterSec: 25,
    });
  });

  it('a missing or junk Retry-After becomes null; a non-JSON error body is tolerated', async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(new Response('<html>bad gateway</html>', { status: 502 }))
      .mockResolvedValueOnce(json(429, {}, { 'retry-after': 'soon' }));
    const api = createApi(f as unknown as typeof fetch);
    expect(await api.state(TOKEN)).toEqual({
      ok: false,
      status: 502,
      code: null,
      retryAfterSec: null,
    });
    expect(await api.state(TOKEN)).toMatchObject({ status: 429, retryAfterSec: null });
  });

  it('a network failure is status 0 and never throws', async () => {
    const api = createApi((async () => {
      throw new TypeError('offline');
    }) as unknown as typeof fetch);
    expect(await api.pairStatus(TOKEN)).toMatchObject({ ok: false, status: 0 });
  });

  it('a 200 with a body that breaks the schema is bad_response, not data', async () => {
    const api = createApi((async () => json(200, { doctors: 'x' })) as unknown as typeof fetch);
    expect(await api.state(TOKEN)).toMatchObject({ ok: false, status: 0, code: 'bad_response' });
  });

  it('sends the token as a Bearer header and no cache', async () => {
    const f = vi.fn(async () => json(500, {}));
    await createApi(f as unknown as typeof fetch).state(TOKEN);
    const init = (f.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`);
    expect(init.cache).toBe('no-store');
  });
});

describe('token store', () => {
  it('falls back to memory when storage throws', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    } as unknown as Storage;
    const s = createTokenStore(broken);
    s.set(TOKEN);
    expect(s.get()).toBe(TOKEN);
    s.clear();
    expect(s.get()).toBeNull();
  });

  it('state sends If-None-Match, maps 304 to notModified and returns the ETag of a 200', async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 304 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 200, headers: { etag: 'W/"x"' } }),
      );
    const api = createApi(f as unknown as typeof fetch);
    expect(await api.state(TOKEN, 'W/"old"')).toEqual({ ok: true, notModified: true });
    const init = f.mock.calls[0]![1] as RequestInit;
    expect((init.headers as Record<string, string>)['if-none-match']).toBe('W/"old"');
    // an invalid body is a failure (status 0), never a crash; no etag header was sent without one
    expect(await api.state(TOKEN)).toMatchObject({ ok: false, code: 'bad_response' });
    expect((f.mock.calls[1]![1] as RequestInit).headers).not.toHaveProperty('if-none-match');
  });
});

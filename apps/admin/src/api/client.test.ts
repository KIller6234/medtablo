// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ApiError } from './errors.js';
import { ACCESS_REFUSED_EVENT, onUnauthorized, request, setActiveBranch } from './client.js';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const errBody = (code: string, message: string) => ({ error: { code, message } });

function stubFetch(impl: (url: string, init: RequestInit) => Promise<Response>) {
  const fn = vi.fn(impl);
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe('active branch header', () => {
  afterEach(() => setActiveBranch(null));
  const header = async (method: 'GET' | 'POST', path: string) => {
    const fetchMock = stubFetch(async () => json(200, {}));
    await request(method, path);
    return new Headers(fetchMock.mock.calls[0]![1].headers).get('x-branch-id');
  };

  it('sends the chosen branch with floors and doctors only', async () => {
    setActiveBranch('br1');
    expect(await header('GET', '/api/floors')).toBe('br1');
    expect(await header('GET', '/api/doctors?floorId=f1')).toBe('br1');
    expect(await header('POST', '/api/doctors/import/preview')).toBe('br1');
    expect(await header('PATCH' as 'POST', '/api/floors/abc')).toBe('br1');
    for (const other of ['/api/screens', '/api/switcher', '/api/floorsx', '/api/settings']) {
      expect(await header('GET', other), other).toBeNull();
    }
  });

  it('sends nothing without a choice', async () => {
    expect(await header('GET', '/api/floors')).toBeNull();
    setActiveBranch('br1');
    setActiveBranch(null);
    expect(await header('GET', '/api/floors')).toBeNull();
  });
});

describe('request', () => {
  it('sends credentials, relative URL and no Content-Type without a body', async () => {
    const fetchMock = stubFetch(async () => json(200, { ok: true }));
    await request('GET', '/api/x');
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/x');
    expect(init.credentials).toBe('include');
    expect(init.cache).toBe('no-store');
    const h = new Headers(init.headers);
    expect(h.get('accept')).toBe('application/json');
    expect(h.has('content-type')).toBe(false);
  });

  it('sends a JSON body with Content-Type', async () => {
    const fetchMock = stubFetch(async () => json(200, {}));
    await request('POST', '/api/x', { body: { a: 1 } });
    const [, init] = fetchMock.mock.calls[0]!;
    expect(new Headers(init.headers).get('content-type')).toBe('application/json');
    expect(init.body).toBe('{"a":1}');
  });

  it('validates the response with the schema', async () => {
    stubFetch(async () => json(200, { n: 1 }));
    await expect(
      request('GET', '/api/x', { schema: z.object({ n: z.number() }) }),
    ).resolves.toEqual({ n: 1 });
    stubFetch(async () => json(200, { n: 'x' }));
    await expect(
      request('GET', '/api/x', { schema: z.object({ n: z.number() }) }),
    ).rejects.toMatchObject({ status: 200, code: 'bad_response', name: 'ApiError' });
  });

  it('wraps a non-JSON 200 body in ApiError(bad_response)', async () => {
    stubFetch(async () => new Response('<html></html>', { status: 200 }));
    await expect(request('GET', '/api/x')).rejects.toMatchObject({
      status: 200,
      code: 'bad_response',
      message: 'Щось пішло не так. Спробуйте ще раз.',
    });
  });

  it('keeps a 500 JSON error as ApiError with its status', async () => {
    stubFetch(async () => json(500, errBody('internal', 'Внутрішня помилка')));
    await expect(request('GET', '/api/x')).rejects.toMatchObject({ status: 500, code: 'internal' });
  });

  it('shows "Недостатньо прав" for 403 and does not log the user out', async () => {
    const listener = vi.fn();
    const off = onUnauthorized(listener);
    stubFetch(async () => json(403, errBody('forbidden', 'Forbidden by server')));
    await expect(request('DELETE', '/api/doctors/1')).rejects.toMatchObject({
      status: 403,
      code: 'forbidden',
      message: 'Недостатньо прав',
    });
    expect(listener).not.toHaveBeenCalled();
    off();
  });

  it('returns undefined for 204', async () => {
    stubFetch(async () => new Response(null, { status: 204 }));
    await expect(request('POST', '/api/auth/logout')).resolves.toBeUndefined();
  });

  it('turns an error body into ApiError', async () => {
    stubFetch(async () => json(423, errBody('account_locked', 'Заблоковано на 5 хв')));
    const err = await request('POST', '/api/auth/login').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 423,
      code: 'account_locked',
      message: 'Заблоковано на 5 хв',
    });
  });

  it('keeps the server message for 429', async () => {
    stubFetch(async () => json(429, errBody('too_many_requests', 'Забагато спроб')));
    await expect(request('GET', '/api/x')).rejects.toMatchObject({
      status: 429,
      message: 'Забагато спроб',
    });
  });

  it('maps a network failure to ApiError(0, network)', async () => {
    stubFetch(async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(request('GET', '/api/x')).rejects.toMatchObject({ status: 0, code: 'network' });
  });

  it('maps a non-JSON error body to code unknown', async () => {
    stubFetch(async () => new Response('<html>502</html>', { status: 502 }));
    await expect(request('GET', '/api/x')).rejects.toMatchObject({ status: 502, code: 'unknown' });
  });

  it('emits onUnauthorized on 401, except for auth/login', async () => {
    const listener = vi.fn();
    const off = onUnauthorized(listener);
    stubFetch(async () => json(401, errBody('unauthorized', 'Потрібна авторизація')));
    await expect(request('GET', '/api/doctors')).rejects.toMatchObject({ status: 401 });
    expect(listener).toHaveBeenCalledTimes(1);
    await expect(request('POST', '/api/auth/login')).rejects.toMatchObject({ status: 401 });
    expect(listener).toHaveBeenCalledTimes(1);
    off();
    await expect(request('GET', '/api/doctors')).rejects.toMatchObject({ status: 401 });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('does not emit onUnauthorized when quiet401 is set', async () => {
    const listener = vi.fn();
    const off = onUnauthorized(listener);
    stubFetch(async () => json(401, errBody('unauthorized', 'x')));
    await expect(request('GET', '/api/auth/me', { quiet401: true })).rejects.toMatchObject({
      status: 401,
    });
    expect(listener).not.toHaveBeenCalled();
    off();
  });

  describe('429 (task 4.3b)', () => {
    const limited = (retry?: string) =>
      new Response(JSON.stringify(errBody('too_many_requests', 'Забагато')), {
        status: 429,
        headers: { 'content-type': 'application/json', ...(retry ? { 'retry-after': retry } : {}) },
      });

    it('carries Retry-After in seconds and is NOT a logout', async () => {
      const listener = vi.fn();
      const off = onUnauthorized(listener);
      stubFetch(async () => limited('17'));
      await expect(request('PATCH', '/api/languages/de/strings')).rejects.toMatchObject({
        status: 429,
        retryAfter: 17,
      });
      expect(listener).not.toHaveBeenCalled();
      off();
    });

    it('ignores a missing or unusable header', async () => {
      stubFetch(async () => limited());
      await expect(request('GET', '/api/x')).rejects.toMatchObject({ retryAfter: undefined });
      stubFetch(async () => limited('Wed, 21 Oct 2026 07:28:00 GMT'));
      await expect(request('GET', '/api/x')).rejects.toMatchObject({ retryAfter: undefined });
    });

    it('keeps Retry-After even when the body is not our JSON', async () => {
      stubFetch(
        async () => new Response('<html>', { status: 429, headers: { 'retry-after': '5' } }),
      );
      await expect(request('GET', '/api/x')).rejects.toMatchObject({ status: 429, retryAfter: 5 });
    });
  });

  it('words a refused support action plainly, unlike a plain 403', async () => {
    stubFetch(async () => json(403, errBody('impersonation_forbidden', 'raw server text')));
    const err = await request('DELETE', '/api/users/u1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 403,
      code: 'impersonation_forbidden',
      message: 'Ця дія недоступна в режимі підтримки.',
    });
    stubFetch(async () => json(403, errBody('forbidden', 'raw server text')));
    await expect(request('DELETE', '/api/users/u1')).rejects.toMatchObject({
      message: 'Недостатньо прав',
    });
  });

  it.each([
    ['access_suspended', 'Кабінет лише для перегляду: доступ призупинено або закрито'],
    ['access_closed', 'Кабінет лише для перегляду: доступ призупинено або закрито'],
    ['access_not_started', 'Доступ ще не розпочато, кабінет лише для перегляду'],
  ])('%s: its own text and the banner is asked to reload', async (code, text) => {
    const heard = vi.fn();
    window.addEventListener(ACCESS_REFUSED_EVENT, heard);
    stubFetch(async () => json(403, errBody(code, 'raw server text')));
    const err = await request('POST', '/api/floors', { body: {} }).catch((e: unknown) => e);
    window.removeEventListener(ACCESS_REFUSED_EVENT, heard);
    expect(err).toMatchObject({ status: 403, code });
    expect((err as ApiError).message).toContain(text);
    expect(heard).toHaveBeenCalledTimes(1);
  });
});

import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cacheName,
  LOGO_CACHE,
  LOGO_KEEP,
  installWorker,
  isStorable,
  purgeForeignPaths,
  routeOf,
  wipeCaches,
  type SwConfig,
  type SwScope,
} from './worker.js';

const ORIGIN = 'https://board.example';
const CFG: SwConfig = {
  buildId: 'b2',
  precache: ['/index.html', '/assets/index-AAA.js', '/assets/index-BBB.css'],
};
const ASSETS = new Set(['/assets/index-AAA.js', '/assets/index-BBB.css']);

const reqOf = (
  path: string,
  init: { method?: string; mode?: string; headers?: Record<string, string> } = {},
) =>
  ({
    method: init.method ?? 'GET',
    url: path.startsWith('http') ? path : ORIGIN + path,
    mode: init.mode ?? 'no-cors',
    headers: new Headers(init.headers),
  }) as Request;

/** A Response as the network gives it (`new Response()` has type "default"). */
function res(
  body: string,
  o: { type?: ResponseType; status?: number; ct?: string; redirected?: boolean } = {},
) {
  const r = new Response(body, {
    status: o.status ?? 200,
    headers: { 'content-type': o.ct ?? 'application/javascript' },
  });
  // A real clone keeps `type` and `redirected`; a constructed one does not, so the fake does it.
  const keep = (x: Response, type: ResponseType, redirected: boolean): Response => {
    Object.defineProperty(x, 'type', { value: type });
    Object.defineProperty(x, 'redirected', { value: redirected });
    const clone = x.clone.bind(x);
    x.clone = () => keep(clone(), type, redirected);
    return x;
  };
  keep(r, o.type ?? 'basic', o.redirected ?? false);
  return r;
}
const HTML =
  '<html><body><div id="root"></div><script src="/assets/index-AAA.js"></script><link href="/assets/index-BBB.css"></body></html>';
const html = () => res(HTML, { ct: 'text/html; charset=utf-8' });

class FakeCache {
  store = new Map<string, Response>();
  async put(k: string | Request, r: Response) {
    this.store.set(typeof k === 'string' ? k : new URL(k.url).pathname, r);
  }
  async match(k: string) {
    return this.store.get(k)?.clone();
  }
  async keys() {
    return [...this.store.keys()].map((k) => new Request(ORIGIN + k));
  }
  async delete(k: string | Request) {
    return this.store.delete(typeof k === 'string' ? k : new URL(k.url).pathname);
  }
}
class FakeCaches {
  all = new Map<string, FakeCache>();
  async open(n: string) {
    if (!this.all.has(n)) this.all.set(n, new FakeCache());
    return this.all.get(n)!;
  }
  async keys() {
    return [...this.all.keys()];
  }
  async delete(n: string) {
    return this.all.delete(n);
  }
}

function makeScope(netImpl: (r: Request) => Promise<Response>) {
  const handlers: Record<string, (e: never) => void> = {};
  const caches = new FakeCaches();
  const clients = [{ url: ORIGIN + '/', navigate: vi.fn(async () => undefined) }];
  const scope = {
    addEventListener: (t: string, fn: (e: never) => void) => (handlers[t] = fn),
    caches: caches as unknown as CacheStorage,
    skipWaiting: vi.fn(async () => undefined),
    clients: {
      claim: vi.fn(async () => undefined),
      matchAll: vi.fn<SwScope['clients']['matchAll']>(async () => clients),
    },
    registration: { unregister: vi.fn(async () => true) },
    location: { origin: ORIGIN },
    fetch: vi.fn(netImpl),
  };
  return { scope: scope as unknown as SwScope & typeof scope, handlers, caches, clients };
}

const lifecycle = async (h: (e: never) => void) => {
  let p: Promise<unknown> = Promise.resolve();
  (h as (e: unknown) => void)({ waitUntil: (x: Promise<unknown>) => (p = x) });
  await p;
};
async function fetchEvent(h: (e: never) => void, request: Request) {
  let answer: Promise<Response> | null = null;
  const waits: Promise<unknown>[] = [];
  (h as (e: unknown) => void)({
    request,
    respondWith: (p: Promise<Response>) => (answer = p),
    waitUntil: (p: Promise<unknown>) => waits.push(p),
  });
  return {
    answered: answer !== null,
    response: answer as Promise<Response> | null,
    done: () => Promise.all(waits),
  };
}

const goodNet = async (r: Request) =>
  new URL(r.url).pathname.startsWith('/assets/') ? res('asset:' + new URL(r.url).pathname) : html();

describe('routeOf: other apps of the origin', () => {
  // The names equal assets of the board on purpose: only the path prefix may keep the worker out.
  const clash = new Set(['/organization/assets/index-X.js', '/admin/assets/x.js']);
  it.each([['/organization/assets/index-X.js'], ['/admin/assets/x.js']])(
    'stays out of %s even when the manifest lists it',
    (p) => {
      expect(routeOf(reqOf(p), ORIGIN, clash)).toBeNull();
      expect(routeOf(reqOf(p, { mode: 'navigate' }), ORIGIN, clash)).toBeNull();
    },
  );
  it('stays out of /organization and /admin without the slash, but not of look-alike board paths', () => {
    expect(routeOf(reqOf('/organization', { mode: 'navigate' }), ORIGIN, ASSETS)).toBeNull();
    expect(routeOf(reqOf('/admin', { mode: 'navigate' }), ORIGIN, ASSETS)).toBeNull();
    const like = new Set(['/administrator.js']);
    expect(routeOf(reqOf('/administrator.js'), ORIGIN, like)).toBe('asset');
  });
});

describe('routeOf', () => {
  const nav = (p: string) => routeOf(reqOf(p, { mode: 'navigate' }), ORIGIN, ASSETS);
  it('takes the shell navigations and the manifest assets', () => {
    expect(nav('/')).toBe('shell');
    expect(nav('/index.html')).toBe('shell');
    expect(nav('/?client=android')).toBe('shell');
    expect(routeOf(reqOf('/assets/index-AAA.js'), ORIGIN, ASSETS)).toBe('asset');
  });

  it.each([
    ['/api/player/state'],
    ['/api'],
    ['/ws/player'],
    ['/ws'],
    ['/admin/'],
    ['/admin/assets/index-AAA.js'],
    ['/admin'],
    ['/organization/'],
    ['/organization/login'],
    ['/organization/assets/index-AAA.js'],
    ['/sw.js'],
    ['/sw-kill.js'],
    ['/assets/unknown-ZZZ.js'],
    ['/assets/index-AAA.js?x=1'],
    ['/favicon.ico'],
  ])('stays out of %s', (p) => {
    expect(routeOf(reqOf(p), ORIGIN, ASSETS)).toBeNull();
    expect(routeOf(reqOf(p, { mode: 'navigate' }), ORIGIN, ASSETS)).toBeNull();
  });

  it('stays out of non-GET, Authorization, Range and cross-origin requests', () => {
    expect(routeOf(reqOf('/', { mode: 'navigate', method: 'POST' }), ORIGIN, ASSETS)).toBeNull();
    expect(
      routeOf(
        reqOf('/assets/index-AAA.js', { headers: { Authorization: 'Bearer x' } }),
        ORIGIN,
        ASSETS,
      ),
    ).toBeNull();
    expect(
      routeOf(reqOf('/assets/index-AAA.js', { headers: { Range: 'bytes=0-9' } }), ORIGIN, ASSETS),
    ).toBeNull();
    expect(routeOf(reqOf('https://evil.example/assets/index-AAA.js'), ORIGIN, ASSETS)).toBeNull();
    expect(routeOf(reqOf('/index.html'), ORIGIN, ASSETS)).toBeNull(); // sub-resource fetch of the shell: no
  });
});

describe('isStorable', () => {
  it('accepts a clean same-origin 200 of the right kind only', () => {
    expect(isStorable(res('x'), 'asset')).toBe(true);
    expect(isStorable(html(), 'shell')).toBe(true);
    expect(isStorable(html(), 'asset')).toBe(false); // a portal page where a script was expected
    expect(isStorable(res('x'), 'shell')).toBe(false);
    expect(isStorable(res('x', { type: 'opaque' }), 'asset')).toBe(false);
    expect(isStorable(res('x', { type: 'cors' }), 'asset')).toBe(false);
    expect(isStorable(res('x', { redirected: true }), 'asset')).toBe(false);
    expect(isStorable(res('x', { status: 404 }), 'asset')).toBe(false);
    expect(isStorable(res('x', { status: 206 }), 'asset')).toBe(false);
  });
});

describe('a lazy asset (the template preview chunk, ADR 0055)', () => {
  const LAZY = { ...CFG, lazy: ['/assets/previewEntry-PPP.js', '/assets/previewEntry-QQQ.css'] };

  it('install does not download it; the worker still routes it as an asset', async () => {
    const { scope, handlers, caches } = makeScope(goodNet);
    installWorker(scope, LAZY);
    await lifecycle(handlers.install!);
    const cache = caches.all.get(cacheName('b2'))!;
    expect([...cache.store.keys()].sort()).toEqual([...CFG.precache].sort());
    const asked = scope.fetch.mock.calls.map(([r]) => new URL((r as Request).url).pathname);
    expect(asked.some((p) => p.includes('previewEntry'))).toBe(false);
    const all = new Set([...ASSETS, ...LAZY.lazy]);
    expect(routeOf(reqOf('/assets/previewEntry-PPP.js'), ORIGIN, all)).toBe('asset');
  });

  it('is cached on its first request (cache first afterwards)', async () => {
    const { scope, handlers, caches } = makeScope(goodNet);
    installWorker(scope, LAZY);
    await lifecycle(handlers.install!);
    const cache = caches.all.get(cacheName('b2'))!;
    const path = '/assets/previewEntry-PPP.js';
    const first = await fetchEvent(handlers.fetch!, reqOf(path));
    expect(await (await first.response!).text()).toBe('asset:' + path);
    expect(cache.store.has(path)).toBe(true);
    scope.fetch.mockClear();
    await (
      await fetchEvent(handlers.fetch!, reqOf(path))
    ).response;
    expect(scope.fetch).not.toHaveBeenCalled();
  });

  it('a path that is neither precached nor lazy is not answered', async () => {
    const { scope, handlers } = makeScope(goodNet);
    installWorker(scope, LAZY);
    await lifecycle(handlers.install!);
    expect((await fetchEvent(handlers.fetch!, reqOf('/assets/other-ZZZ.js'))).answered).toBe(false);
  });
});

describe('install / activate', () => {
  it('precaches the shell and every asset under a versioned name, then skips waiting', async () => {
    const { scope, handlers, caches } = makeScope(goodNet);
    installWorker(scope, CFG);
    await lifecycle(handlers.install!);
    const cache = caches.all.get(cacheName('b2'))!;
    expect([...cache.store.keys()].sort()).toEqual([...CFG.precache].sort());
    expect(scope.skipWaiting).toHaveBeenCalledTimes(1);
    // The new generation is never filled from the HTTP cache of the old one.
    expect(scope.fetch.mock.calls.every(([r]) => (r as Request).cache === 'reload')).toBe(true);
  });

  it('a failed precache (a portal answers, a 500, offline) fails the install: no skipWaiting, nothing kept as good', async () => {
    for (const bad of [
      async () => html(), // html where scripts are expected
      async () => res('boom', { status: 500 }),
      async () => {
        throw new TypeError('offline');
      },
      async (r: Request) =>
        new URL(r.url).pathname === '/index.html'
          ? res('<p>login</p>', { ct: 'text/html' })
          : res('a'),
    ]) {
      const { scope, handlers } = makeScope(bad);
      installWorker(scope, CFG);
      await expect(lifecycle(handlers.install!)).rejects.toBeDefined();
      expect(scope.skipWaiting).not.toHaveBeenCalled();
    }
  });

  it('activate deletes old shell caches (and only ours), keeps the current one, then claims', async () => {
    const { scope, handlers, caches } = makeScope(goodNet);
    await caches.open(cacheName('old1'));
    await caches.open(cacheName('b2'));
    await caches.open('someone-elses-cache');
    installWorker(scope, CFG);
    await lifecycle(handlers.activate!);
    expect([...caches.all.keys()].sort()).toEqual(['medtablo-shell-b2', 'someone-elses-cache']);
    expect(scope.clients.claim).toHaveBeenCalled();
  });
});

describe('fetch', () => {
  async function installed(net = goodNet) {
    const ctx = makeScope(net);
    installWorker(ctx.scope, CFG);
    await lifecycle(ctx.handlers.install!);
    return ctx;
  }

  it('does not answer /api, /ws, /admin, non-GET or Authorization requests at all', async () => {
    const { scope, handlers } = await installed();
    scope.fetch.mockClear();
    for (const r of [
      reqOf('/api/player/state'),
      reqOf('/api/player/state', { headers: { Authorization: 'Bearer secret' } }),
      reqOf('/ws/player'),
      reqOf('/admin/', { mode: 'navigate' }),
      reqOf('/organization/login', { mode: 'navigate' }),
      reqOf('/api/x', { method: 'POST' }),
    ]) {
      expect((await fetchEvent(handlers.fetch!, r)).answered).toBe(false);
    }
    expect(scope.fetch).not.toHaveBeenCalled();
  });

  it('serves a precached asset from the cache without touching the network', async () => {
    const { scope, handlers } = await installed();
    scope.fetch.mockClear();
    const ev = await fetchEvent(handlers.fetch!, reqOf('/assets/index-AAA.js'));
    expect(await (await ev.response!).text()).toBe('asset:/assets/index-AAA.js');
    expect(scope.fetch).not.toHaveBeenCalled();
  });

  it('asset missing from the cache: network, stored only when clean', async () => {
    const { scope, handlers, caches } = await installed();
    const cache = caches.all.get('medtablo-shell-b2')!;
    cache.store.delete('/assets/index-BBB.css');
    scope.fetch.mockResolvedValueOnce(res('css', { ct: 'text/css' }));
    await (
      await fetchEvent(handlers.fetch!, reqOf('/assets/index-BBB.css'))
    ).response;
    expect(cache.store.has('/assets/index-BBB.css')).toBe(true);
    cache.store.delete('/assets/index-BBB.css');
    scope.fetch.mockResolvedValueOnce(res('<html>portal</html>', { ct: 'text/html' }));
    const out = await (await fetchEvent(handlers.fetch!, reqOf('/assets/index-BBB.css'))).response!;
    expect(await out.text()).toContain('portal'); // the page gets what the network said
    expect(cache.store.has('/assets/index-BBB.css')).toBe(false); // but it is not kept
  });

  it('navigation online: network answer wins and refreshes the cached shell', async () => {
    const newer =
      '<html><div id="root"></div><script src="/assets/index-AAA.js"></script><!-- v2 --></html>';
    const { scope, handlers, caches } = await installed();
    scope.fetch.mockResolvedValueOnce(res(newer, { ct: 'text/html' }));
    const ev = await fetchEvent(handlers.fetch!, reqOf('/', { mode: 'navigate' }));
    expect(await (await ev.response!).text()).toBe(newer);
    await ev.done();
    expect(await (await caches.all.get('medtablo-shell-b2')!.match('/index.html'))!.text()).toBe(
      newer,
    );
  });

  it('navigation with no network at all: the cached shell (a cold start without internet)', async () => {
    const { scope, handlers } = await installed();
    scope.fetch.mockRejectedValue(new TypeError('Failed to fetch'));
    const ev = await fetchEvent(handlers.fetch!, reqOf('/', { mode: 'navigate' }));
    expect(await (await ev.response!).text()).toBe(HTML);
    await ev.done();
  });

  describe('slow network', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('after 3 s the cached shell is served; a reply that never comes does not block', async () => {
      const { scope, handlers } = await installed();
      scope.fetch.mockImplementation(() => new Promise(() => {}));
      const ev = await fetchEvent(handlers.fetch!, reqOf('/', { mode: 'navigate' }));
      let out: Response | null = null;
      void ev.response!.then((r) => (out = r));
      await vi.advanceTimersByTimeAsync(2_900);
      expect(out).toBeNull();
      await vi.advanceTimersByTimeAsync(200);
      expect(await (out as Response | null)!.text()).toBe(HTML);
    });

    it('no cached shell yet: keeps waiting for the network instead of failing', async () => {
      const ctx = makeScope(goodNet);
      installWorker(ctx.scope, CFG); // not installed: empty cache
      let release!: (r: Response) => void;
      ctx.scope.fetch.mockImplementation(() => new Promise((r) => (release = r)));
      const ev = await fetchEvent(ctx.handlers.fetch!, reqOf('/', { mode: 'navigate' }));
      let out: Response | null = null;
      void ev.response!.then((r) => (out = r));
      await vi.advanceTimersByTimeAsync(10_000);
      expect(out).toBeNull();
      release(html());
      await vi.advanceTimersByTimeAsync(0);
      expect(out).not.toBeNull();
    });
  });

  it('a shell answer that is a redirect, a portal page or an error is served but never cached', async () => {
    const { scope, handlers, caches } = await installed();
    const cache = caches.all.get('medtablo-shell-b2')!;
    for (const bad of [
      res(HTML, { ct: 'text/html', redirected: true }),
      res('<p>Wi-Fi login</p>', { ct: 'text/html' }),
      res(HTML, { ct: 'text/html', status: 503 }),
    ]) {
      scope.fetch.mockResolvedValueOnce(bad);
      const ev = await fetchEvent(handlers.fetch!, reqOf('/', { mode: 'navigate' }));
      await ev.response;
      await ev.done();
      expect(await (await cache.match('/index.html'))!.text()).toBe(HTML);
    }
  });

  it('a background-refreshed shell that references assets outside the precache is not stored (another build)', async () => {
    const { scope, handlers, caches } = await installed();
    const other =
      '<html><div id="root"></div><script src="/assets/index-OTHER.js"></script></html>';
    scope.fetch.mockResolvedValueOnce(res(other, { ct: 'text/html' }));
    const ev = await fetchEvent(handlers.fetch!, reqOf('/', { mode: 'navigate' }));
    expect(await (await ev.response!).text()).toBe(other); // the page still gets the network answer
    await ev.done();
    expect(await (await caches.all.get('medtablo-shell-b2')!.match('/index.html'))!.text()).toBe(
      HTML,
    );
  });

  it('a shell without the app root is not stored even if it mentions /assets/', async () => {
    const { scope, handlers, caches } = await installed();
    scope.fetch.mockResolvedValueOnce(
      res('<html>/assets/index-AAA.js login</html>', { ct: 'text/html' }),
    );
    const ev = await fetchEvent(handlers.fetch!, reqOf('/', { mode: 'navigate' }));
    await ev.response;
    await ev.done();
    expect(await (await caches.all.get('medtablo-shell-b2')!.match('/index.html'))!.text()).toBe(
      HTML,
    );
  });

  it.each([500, 502, 503, 521, 404])(
    'a fast %i answer loses to the cached shell',
    async (status) => {
      const { scope, handlers } = await installed();
      scope.fetch.mockResolvedValueOnce(res('<h1>error</h1>', { ct: 'text/html', status }));
      const ev = await fetchEvent(handlers.fetch!, reqOf('/', { mode: 'navigate' }));
      expect(await (await ev.response!).text()).toBe(HTML);
      await ev.done();
    },
  );

  it('a fast error answer with NO cached shell is still shown (nothing better exists)', async () => {
    const ctx = makeScope(goodNet);
    installWorker(ctx.scope, CFG);
    ctx.scope.fetch.mockResolvedValueOnce(res('<h1>error</h1>', { ct: 'text/html', status: 503 }));
    const ev = await fetchEvent(ctx.handlers.fetch!, reqOf('/', { mode: 'navigate' }));
    expect((await ev.response!).status).toBe(503);
  });

  it('a cache.put failure (quota, Vary: *) does not lose the network response', async () => {
    const { scope, handlers, caches } = await installed();
    const cache = caches.all.get('medtablo-shell-b2')!;
    cache.store.delete('/assets/index-BBB.css');
    cache.put = async () => {
      throw new DOMException('full', 'QuotaExceededError');
    };
    scope.fetch.mockResolvedValueOnce(res('css-body', { ct: 'text/css' }));
    const out = await (await fetchEvent(handlers.fetch!, reqOf('/assets/index-BBB.css'))).response!;
    expect(await out.text()).toBe('css-body');
  });

  it('keeps nothing under a key that depends on the request (no query, no headers, no token in keys)', async () => {
    const { handlers, caches } = await installed();
    await (
      await fetchEvent(handlers.fetch!, reqOf('/?token=st_secret', { mode: 'navigate' }))
    ).response;
    const keys = [...caches.all.values()].flatMap((c) => [...c.store.keys()]);
    expect(keys.join()).not.toContain('secret');
    expect(keys.every((k) => k === '/index.html' || /^\/assets\/[\w.-]+$/.test(k))).toBe(true);
  });
});

describe('kill variant', () => {
  it('answers nothing, wipes our caches, unregisters, reloads open pages', async () => {
    const { scope, handlers, caches, clients } = makeScope(goodNet);
    await caches.open('medtablo-shell-b1');
    await caches.open('medtablo-shell-b2');
    await caches.open('other');
    installWorker(scope, { ...CFG, kill: true });
    expect(handlers.fetch).toBeUndefined();
    await lifecycle(handlers.install!);
    expect(scope.skipWaiting).toHaveBeenCalled();
    await lifecycle(handlers.activate!);
    expect([...caches.all.keys()]).toEqual(['other']);
    expect(scope.registration.unregister).toHaveBeenCalled();
    expect(clients[0]!.navigate).toHaveBeenCalledWith(ORIGIN + '/');
    expect(scope.clients.claim).not.toHaveBeenCalled();
  });

  it('reloads only the pages this worker controls, asked before unregistering (no reload loop)', async () => {
    const { scope, handlers } = makeScope(goodNet);
    const order: string[] = [];
    scope.clients.matchAll.mockImplementation(async (opts) => {
      order.push('matchAll');
      // An uncontrolled page (it just registered this very file) is returned only on request.
      return opts.includeUncontrolled ? [{ url: 'u', navigate: vi.fn() }] : [];
    });
    scope.registration.unregister.mockImplementation(async () => {
      order.push('unregister');
      return true;
    });
    installWorker(scope, { ...CFG, kill: true });
    await lifecycle(handlers.activate!);
    expect(scope.clients.matchAll).toHaveBeenCalledWith({
      type: 'window',
      includeUncontrolled: false,
    });
    expect(order).toEqual(['matchAll', 'unregister']);
  });

  it('survives a failing CacheStorage', async () => {
    const { scope, handlers } = makeScope(goodNet);
    (scope.caches as unknown as { keys: () => Promise<string[]> }).keys = async () => {
      throw new Error('denied');
    };
    installWorker(scope, { ...CFG, kill: true });
    await expect(lifecycle(handlers.activate!)).resolves.toBeUndefined();
    expect(scope.registration.unregister).toHaveBeenCalled();
  });
});

describe('wipeCaches', () => {
  it('leaves foreign caches alone', async () => {
    const c = new FakeCaches();
    await c.open('medtablo-shell-x');
    await c.open('keep');
    await wipeCaches(c as unknown as CacheStorage);
    expect([...c.all.keys()]).toEqual(['keep']);
  });
});

describe('the organization logo (A.1: the only /api path the worker caches)', () => {
  const TOKEN = '1'.repeat(32);
  const hashOf = (body: string) => createHash('sha256').update(body).digest('hex');
  const pathOf = (body: string, token = TOKEN) => `/api/player/logo/${hashOf(body)}-${token}`;
  const img = (body = 'png', ct = 'image/png') => res(body, { ct });
  const netFor = (body: string) => async (r: Request) =>
    new URL(r.url).pathname.startsWith('/api/player/logo/') ? img(body) : goodNet(r);

  it('routes exactly the content-addressed path, GET, same origin, no query, no token', () => {
    const ok = pathOf('x');
    expect(routeOf(reqOf(ok), ORIGIN, ASSETS)).toBe('logo');
    for (const p of [
      '/api/player/logo/',
      `/api/player/logo/${'a'.repeat(64)}`, // the bare hash is not an address
      `/api/player/logo/${'a'.repeat(63)}-${TOKEN}`,
      `/api/player/logo/${'A'.repeat(64)}-${TOKEN}`,
      `/api/player/logo/${'a'.repeat(64)}-${'1'.repeat(31)}`,
      `${ok}/x`,
      `${ok}?x=1`,
      `/api/player/logo/../state`,
      '/api/settings/organization/logo',
    ]) {
      expect(routeOf(reqOf(p), ORIGIN, ASSETS), p).toBeNull();
    }
    expect(routeOf(reqOf(ok, { headers: { Authorization: 'x' } }), ORIGIN, ASSETS)).toBeNull();
    expect(routeOf(reqOf(ok, { method: 'PUT' }), ORIGIN, ASSETS)).toBeNull();
    expect(routeOf(reqOf(`https://evil.example${ok}`), ORIGIN, ASSETS)).toBeNull();
  });

  it('is cache first: the network once, then the copy (works offline for as long as it is kept)', async () => {
    const { scope, handlers, caches } = makeScope(netFor('bytes'));
    installWorker(scope, CFG);
    const first = await fetchEvent(handlers.fetch!, reqOf(pathOf('bytes')));
    expect(await (await first.response!).text()).toBe('bytes');
    expect(caches.all.get(LOGO_CACHE)!.store.has(pathOf('bytes'))).toBe(true);
    scope.fetch.mockRejectedValue(new TypeError('offline'));
    const again = await fetchEvent(handlers.fetch!, reqOf(pathOf('bytes')));
    expect(await (await again.response!).text()).toBe('bytes');
  });

  it('does not remember a body whose SHA-256 is not the one in the address (a forged 200 image/png)', async () => {
    const { scope, handlers, caches } = makeScope(netFor('forged picture'));
    installWorker(scope, CFG);
    const answer = await fetchEvent(handlers.fetch!, reqOf(pathOf('the real picture')));
    // The page still gets what the network said (the browser decides what to draw)...
    expect(await (await answer.response!).text()).toBe('forged picture');
    // ...but nothing is kept: the next request goes to the network again.
    expect([...(caches.all.get(LOGO_CACHE)?.store.keys() ?? [])]).toEqual([]);
    scope.fetch.mockImplementation(async () => img('the real picture'));
    const next = await fetchEvent(handlers.fetch!, reqOf(pathOf('the real picture')));
    expect(await (await next.response!).text()).toBe('the real picture');
    expect(caches.all.get(LOGO_CACHE)!.store.has(pathOf('the real picture'))).toBe(true);
  });

  it('does not store a body over 512 KB even when its hash matches', async () => {
    const big = 'x'.repeat(512 * 1024 + 1);
    const { scope, handlers, caches } = makeScope(netFor(big));
    installWorker(scope, CFG);
    await (
      await fetchEvent(handlers.fetch!, reqOf(pathOf(big)))
    ).response;
    expect([...(caches.all.get(LOGO_CACHE)?.store.keys() ?? [])]).toEqual([]);
  });

  it('stores only a clean image answer (not a 404, a portal page or an SVG) and keeps at most LOGO_KEEP images (logo and board background share the cache)', async () => {
    for (const bad of [
      res('x', { status: 404, ct: 'application/json' }),
      res('<html>', { ct: 'text/html' }),
      res('<svg/>', { ct: 'image/svg+xml' }),
      res('x', { type: 'opaque', ct: 'image/png' }),
    ]) {
      const { scope, handlers, caches } = makeScope(async () => bad.clone());
      installWorker(scope, CFG);
      const body = (await bad.clone().text()) || 'x';
      await (
        await fetchEvent(handlers.fetch!, reqOf(pathOf(body)))
      ).response;
      expect([...(caches.all.get(LOGO_CACHE)?.store.keys() ?? [])]).toEqual([]);
    }
    const bodies = Array.from({ length: LOGO_KEEP + 1 }, (_, i) => `image-${i}`);
    const { scope, handlers, caches } = makeScope(async (r) => {
      const url = new URL(r.url).pathname;
      return img(bodies.find((b) => url === pathOf(b)) ?? 'none');
    });
    installWorker(scope, CFG);
    for (const b of bodies) await (await fetchEvent(handlers.fetch!, reqOf(pathOf(b)))).response;
    expect([...caches.all.get(LOGO_CACHE)!.store.keys()]).toHaveLength(LOGO_KEEP);
    expect(caches.all.get(LOGO_CACHE)!.store.has(pathOf(bodies.at(-1)!))).toBe(true);
    expect(caches.all.get(LOGO_CACHE)!.store.has(pathOf(bodies[0]!))).toBe(false);
  });

  it('survives a new shell generation (activate cleanup leaves the logo cache) and the kill switch wipes it', async () => {
    const { scope, handlers, caches } = makeScope(netFor('x'));
    await caches.open(LOGO_CACHE);
    await caches.open(cacheName('old'));
    installWorker(scope, CFG);
    await lifecycle(handlers.activate!);
    expect(caches.all.has(LOGO_CACHE)).toBe(true);
    await wipeCaches(caches as unknown as CacheStorage);
    expect(caches.all.has(LOGO_CACHE)).toBe(false);
  });
});

describe('legacy cabinet cache under /admin/ (ADR 0027)', () => {
  it('activation deletes entries of /admin/ and /organization/ from every shell cache, keeps the board', async () => {
    const ctx = makeScope(goodNet);
    installWorker(ctx.scope, CFG);
    const old = await ctx.caches.open('medtablo-shell-old');
    await old.put('/admin/index.html', html());
    await old.put('/admin/assets/index-OLD.js', res('x'));
    await old.put('/organization/index.html', html());
    await old.put('/assets/index-AAA.js', res('board'));
    const cur = await ctx.caches.open('medtablo-shell-b2');
    await cur.put('/admin/index.html', html());
    await cur.put('/index.html', html());
    const other = await ctx.caches.open('unrelated');
    await other.put('/admin/index.html', html());

    await lifecycle(ctx.handlers.activate!);

    expect(ctx.caches.all.has('medtablo-shell-old')).toBe(false);
    expect([...cur.store.keys()]).toEqual(['/index.html']);
    expect([...other.store.keys()]).toEqual(['/admin/index.html']);
  });

  it('purgeForeignPaths removes only entries under the given prefixes', async () => {
    const caches = new FakeCaches();
    const c = await caches.open('medtablo-shell-b9');
    await c.put('/admin/a.js', res('1'));
    await c.put('/administrator.js', res('2'));
    await c.put('/organization/x', res('3'));
    await purgeForeignPaths(caches as unknown as CacheStorage, ['/admin', '/organization']);
    expect([...c.store.keys()]).toEqual(['/administrator.js']);
  });

  it('never throws when the cache API fails', async () => {
    const broken = { keys: async () => Promise.reject(new Error('no')) } as unknown as CacheStorage;
    await expect(purgeForeignPaths(broken, ['/admin'])).resolves.toBeUndefined();
  });
});

describe('foreign prefixes from the build config', () => {
  const custom = ['/admin', '/organization', '/clinic', '/ops'];
  it('routeOf stays out of a configured prefix, and defaults still apply without a config', () => {
    const nav = (p: string) => reqOf(p, { mode: 'navigate' });
    expect(routeOf(nav('/clinic/login'), ORIGIN, ASSETS, custom)).toBeNull();
    expect(routeOf(nav('/ops'), ORIGIN, ASSETS, custom)).toBeNull();
    expect(routeOf(nav('/clinic/login'), ORIGIN, ASSETS)).toBeNull(); // not in defaults: the shell
    expect(routeOf(nav('/'), ORIGIN, ASSETS, custom)).toBe('shell');
  });

  it('the fetch handler and the activation purge use cfg.foreign', async () => {
    const ctx = makeScope(goodNet);
    installWorker(ctx.scope, { ...CFG, foreign: custom });
    const cur = await ctx.caches.open('medtablo-shell-b2');
    await cur.put('/clinic/index.html', html());
    await cur.put('/index.html', html());
    await lifecycle(ctx.handlers.activate!);
    expect([...cur.store.keys()]).toEqual(['/index.html']);
  });
});

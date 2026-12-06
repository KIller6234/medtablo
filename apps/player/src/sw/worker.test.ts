import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cacheName,
  installWorker,
  isStorable,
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

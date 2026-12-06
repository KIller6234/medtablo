/**
 * The service worker of the board (ADR 0012 section 5, amendments 62-). Hand-written, no Workbox.
 * This file has NO imports: the Vite plugin `swPlugin` transpiles it, drops the `export` keywords
 * and appends `installWorker(self, CONFIG)`, so it must stay one self-contained script. Tests import
 * it and drive `installWorker` with a fake scope.
 *
 * What it does: precache the shell (`/index.html` + every hashed asset of the build) into
 * `medtablo-shell-<buildId>`; assets cache-first; navigations network-first (3 s) falling back to the
 * cached shell. What it never does: touch `/api/*`, `/ws*`, `/admin/*`, `/sw*.js`, non-GET, cross-origin,
 * Range, Authorization or query-string requests (a plain `return` from the fetch handler = the browser
 * does what it would do without a worker), nor store a response that is not a clean same-origin 200.
 */
export interface SwConfig {
  /** Short hash of the build; part of the cache name. */
  buildId: string;
  /** Same-origin paths: `/index.html` and the hashed assets. */
  precache: string[];
  /** The kill variant: no caching at all, wipes everything and unregisters itself. */
  kill?: boolean;
  /** How long a navigation waits for the network before the cached shell is served (ms). */
  navTimeoutMs?: number;
}

export const CACHE_PREFIX = 'medtablo-shell-';
export const SHELL_PATH = '/index.html';
export const NAV_TIMEOUT_MS = 3_000;
export const cacheName = (buildId: string): string => CACHE_PREFIX + buildId;

export type Route = 'shell' | 'asset' | null;

/** The slice of a Request the router reads (a real `Request` fits). */
export interface RouteRequest {
  method: string;
  url: string;
  mode: string;
  headers: { has(name: string): boolean };
}

/**
 * Which requests the worker may answer. Anything else returns `null`: the worker stays out of it.
 * The asset allow-list is exact (pathname in the build manifest, no query string), so a request
 * cannot make the worker create arbitrary cache entries.
 */
export function routeOf(req: RouteRequest, origin: string, assets: ReadonlySet<string>): Route {
  if (req.method !== 'GET') return null;
  if (req.headers.has('authorization') || req.headers.has('range')) return null;
  let url: URL;
  try {
    url = new URL(req.url);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;
  const p = url.pathname;
  if (p === '/api' || p.startsWith('/api/')) return null;
  if (p === '/ws' || p.startsWith('/ws/')) return null;
  if (p === '/admin' || p.startsWith('/admin/')) return null;
  if (p === '/sw.js' || p === '/sw-kill.js') return null;
  if (req.mode === 'navigate' && (p === '/' || p === SHELL_PATH)) return 'shell';
  if (url.search === '' && assets.has(p)) return 'asset';
  return null;
}

/**
 * A response may enter the cache only if it is a clean same-origin 200: not an opaque or CORS
 * response, not the result of a redirect (a captive portal or a login page in front of the server),
 * and of the right type (an HTML page where a script was asked for is a portal, not our asset).
 */
export function isStorable(res: Response, kind: 'shell' | 'asset'): boolean {
  if (!res.ok || res.status !== 200 || res.type !== 'basic' || res.redirected) return false;
  const type = res.headers.get('content-type') ?? '';
  const html = /text\/html/i.test(type);
  return kind === 'shell' ? html : !html;
}

/**
 * The shell must be OUR index.html of THIS build: it has the app root and every `/assets/...` it
 * references is in the precache list (so a page of another build, or a portal page that merely
 * mentions the word, is never stored next to the wrong asset allow-list).
 */
export async function looksLikeShell(res: Response, assets: ReadonlySet<string>): Promise<boolean> {
  try {
    const text = await res.clone().text();
    if (!text.includes('id="root"')) return false;
    const refs = text.match(/\/assets\/[^"'\s)<>?#]+/g);
    return refs !== null && refs.every((r) => assets.has(r));
  } catch {
    return false;
  }
}

/** The part of a service worker global scope the worker uses (a fake in the tests). */
export interface SwScope {
  addEventListener(type: string, fn: (e: never) => void): void;
  caches: CacheStorage;
  skipWaiting(): Promise<void>;
  clients: {
    claim(): Promise<void>;
    matchAll(opts: {
      type: 'window';
      includeUncontrolled: boolean;
    }): Promise<{ url: string; navigate?(url: string): Promise<unknown> }[]>;
  };
  registration: { unregister(): Promise<boolean> };
  location: { origin: string };
  fetch: (input: Request | string, init?: RequestInit) => Promise<Response>;
}
interface ExtendableLike {
  waitUntil(p: Promise<unknown>): void;
}
interface FetchEventLike extends ExtendableLike {
  request: Request;
  respondWith(p: Promise<Response>): void;
}

/** Delete every cache of this worker family (kill switch). Never throws. */
export async function wipeCaches(caches: CacheStorage): Promise<void> {
  try {
    for (const key of await caches.keys()) {
      if (key.startsWith(CACHE_PREFIX)) await caches.delete(key);
    }
  } catch {
    /* nothing more to do */
  }
}

export function installWorker(scope: SwScope, cfg: SwConfig): void {
  if (cfg.kill) {
    // The kill variant: replaces a live worker (operator copies `sw-kill.js` over `sw.js`), wipes
    // the caches, unregisters itself and reloads the open pages so they run without a worker.
    scope.addEventListener('install', (e: ExtendableLike) => e.waitUntil(scope.skipWaiting()));
    scope.addEventListener('activate', (e: ExtendableLike) =>
      e.waitUntil(
        (async () => {
          // Only the pages THIS worker controls (they ran the old worker), asked BEFORE unregistering.
          // An uncontrolled page (one that just registered this very file, because the kill file is
          // still in place) is left alone: reloading it would register again and loop forever.
          const pages = await scope.clients
            .matchAll({ type: 'window', includeUncontrolled: false })
            .catch(() => []);
          await wipeCaches(scope.caches);
          await scope.registration.unregister().catch(() => false);
          for (const page of pages) await page.navigate?.(page.url).catch(() => undefined);
        })(),
      ),
    );
    return;
  }

  const name = cacheName(cfg.buildId);
  const assets = new Set(cfg.precache.filter((p) => p !== SHELL_PATH));
  const navTimeout = cfg.navTimeoutMs ?? NAV_TIMEOUT_MS;

  async function precache(): Promise<void> {
    const cache = await scope.caches.open(name);
    for (const path of cfg.precache) {
      const shell = path === SHELL_PATH;
      // `reload`: never fill the new generation from the HTTP cache of the old one.
      const res = await scope.fetch(new Request(scope.location.origin + path, { cache: 'reload' }));
      if (
        !isStorable(res, shell ? 'shell' : 'asset') ||
        (shell && !(await looksLikeShell(res, assets)))
      )
        throw new Error('precache refused');
      await cache.put(path, res);
    }
  }

  async function cleanup(): Promise<void> {
    for (const key of await scope.caches.keys()) {
      if (key.startsWith(CACHE_PREFIX) && key !== name) await scope.caches.delete(key);
    }
  }

  async function cachedShell(): Promise<Response | undefined> {
    const cache = await scope.caches.open(name);
    return cache.match(SHELL_PATH);
  }

  async function refreshShell(net: Promise<Response>): Promise<void> {
    try {
      const res = await net;
      if (isStorable(res, 'shell') && (await looksLikeShell(res, assets)))
        await (await scope.caches.open(name)).put(SHELL_PATH, res.clone());
    } catch {
      /* the cached copy stays */
    }
  }

  async function shell(req: Request, e: ExtendableLike): Promise<Response> {
    const net = scope.fetch(req);
    // The clone is for the cache; the page gets the original. `net` is shared by both uses.
    const copy = net.then((r) => r.clone());
    copy.catch(() => undefined);
    e.waitUntil(refreshShell(copy));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), navTimeout);
    });
    try {
      const first = await Promise.race([net, timeout]);
      if (first?.ok) return first;
      // A fast error answer (502/503, a Cloudflare page, nginx during a restart) loses to a good copy.
      if (first) return (await cachedShell().catch(() => undefined)) ?? first;
      // Slow network: the cached shell if there is one, else keep waiting for the network.
      return (await cachedShell().catch(() => undefined)) ?? (await net);
    } catch (err) {
      const cached = await cachedShell().catch(() => undefined);
      if (cached) return cached;
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async function asset(req: Request, path: string): Promise<Response> {
    const cache = await scope.caches.open(name);
    const hit = await cache.match(path);
    if (hit) return hit;
    const res = await scope.fetch(req);
    if (isStorable(res, 'asset')) {
      // A full quota or `Vary: *` must not lose a response the network gave us.
      try {
        await cache.put(path, res.clone());
      } catch {
        /* served uncached */
      }
    }
    return res;
  }

  scope.addEventListener('install', (e: ExtendableLike) =>
    // `skipWaiting` only after the whole shell is stored: a failed precache leaves the old worker.
    e.waitUntil(precache().then(() => scope.skipWaiting())),
  );
  scope.addEventListener('activate', (e: ExtendableLike) =>
    e.waitUntil(cleanup().then(() => scope.clients.claim())),
  );
  scope.addEventListener('fetch', (e: FetchEventLike) => {
    const kind = routeOf(e.request, scope.location.origin, assets);
    if (kind === 'shell') e.respondWith(shell(e.request, e));
    else if (kind === 'asset') e.respondWith(asset(e.request, new URL(e.request.url).pathname));
  });
}

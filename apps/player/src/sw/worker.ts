/**
 * The service worker of the board (ADR 0012 section 5, amendments 62-). Hand-written, no Workbox.
 * This file has NO imports: the Vite plugin `swPlugin` transpiles it, drops the `export` keywords
 * and appends `installWorker(self, CONFIG)`, so it must stay one self-contained script. Tests import
 * it and drive `installWorker` with a fake scope.
 *
 * What it does: precache the shell (`/index.html` + every hashed asset of the build) into
 * `medtablo-shell-<buildId>`; assets cache-first; navigations network-first (3 s) falling back to the
 * cached shell. What it never does: touch `/api/*` (the one exception is the content-addressed logo image), `/ws*`, `/admin/*` and `/organization/*` (the superadmin and the cabinet, ADR 0027), `/sw*.js`, non-GET, cross-origin,
 * Range, Authorization or query-string requests (a plain `return` from the fetch handler = the browser
 * does what it would do without a worker), nor store a response that is not a clean same-origin 200.
 */
export interface SwConfig {
  /** Short hash of the build; part of the cache name. */
  buildId: string;
  /** Same-origin paths: `/index.html` and the hashed assets. */
  precache: string[];
  /** Same-origin assets the worker serves and caches when first asked for, but does not download at install. */
  lazy?: string[];
  /** The kill variant: no caching at all, wipes everything and unregisters itself. */
  kill?: boolean;
  /** How long a navigation waits for the network before the cached shell is served (ms). */
  navTimeoutMs?: number;
  /**
   * Path prefixes of the other apps on this origin (the superadmin and the cabinet base paths of the
   * build, `VITE_*` variables read by `swPlugin`). Absent = `FOREIGN_PREFIXES`.
   */
  foreign?: string[];
}

export const CACHE_PREFIX = 'medtablo-shell-';
export const SHELL_PATH = '/index.html';
export const NAV_TIMEOUT_MS = 3_000;
export const cacheName = (buildId: string): string => CACHE_PREFIX + buildId;
/**
 * The organization logo (task A.1): the one `/api` path the worker caches. Its address is the SHA-256
 * of its bytes (plus a random token), so a cached copy can never be stale; a new logo has a new address,
 * and the worker verifies the hash of what it stores. Not part of the
 * shell cache (a new build must not throw the logo away). At most `LOGO_KEEP` copies are kept.
 * The board background picture (P2.14, ADR 0045) is served from the same address space and cached the same
 * way, so the room holds the logo, the picture and their few predecessors.
 */
export const LOGO_CACHE = 'medtablo-logo';
export const LOGO_KEEP = 6;
const LOGO_PATH = /^\/api\/player\/logo\/([0-9a-f]{64})-[0-9a-f]{32}$/;
/** The server never stores a logo above this; a bigger body is not one (and is not cached). */
const LOGO_MAX_BYTES = 512 * 1024;

/**
 * Paths owned by other apps on this origin (ADR 0027): the worker never answers them and never keeps
 * their pages. `/admin/` held the old cabinet before the move, so activation also wipes its old entries.
 */
export const FOREIGN_PREFIXES: readonly string[] = ['/admin', '/organization', '/widget'];
const isForeign = (p: string, prefixes: readonly string[]): boolean =>
  prefixes.some((x) => p === x || p.startsWith(x + '/'));

export type Route = 'shell' | 'asset' | 'logo' | null;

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
export function routeOf(
  req: RouteRequest,
  origin: string,
  assets: ReadonlySet<string>,
  foreign: readonly string[] = FOREIGN_PREFIXES,
): Route {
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
  if (url.search === '' && LOGO_PATH.test(p)) return 'logo';
  if (p === '/api' || p.startsWith('/api/')) return null;
  if (p === '/ws' || p.startsWith('/ws/')) return null;
  if (isForeign(p, foreign)) return null;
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
export function isStorable(res: Response, kind: 'shell' | 'asset' | 'logo'): boolean {
  if (!res.ok || res.status !== 200 || res.type !== 'basic' || res.redirected) return false;
  const type = res.headers.get('content-type') ?? '';
  // A logo is one of the three raster types the server accepts (never SVG, never a portal page).
  if (kind === 'logo') return /^image\/(png|jpeg|webp)$/i.test(type);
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
      if (key.startsWith(CACHE_PREFIX) || key === LOGO_CACHE) await caches.delete(key);
    }
  } catch {
    /* nothing more to do */
  }
}

/**
 * Delete cache entries under the given path prefixes from every cache of this worker family
 * (old cabinet pages that lived under `/admin/`). Never throws.
 */
export async function purgeForeignPaths(
  caches: CacheStorage,
  prefixes: readonly string[],
): Promise<void> {
  try {
    for (const key of await caches.keys()) {
      if (!key.startsWith(CACHE_PREFIX)) continue;
      const cache = await caches.open(key);
      for (const req of await cache.keys()) {
        if (isForeign(new URL(req.url).pathname, prefixes)) await cache.delete(req);
      }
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
  const assets = new Set([...cfg.precache.filter((p) => p !== SHELL_PATH), ...(cfg.lazy ?? [])]);
  const foreign = cfg.foreign ?? FOREIGN_PREFIXES;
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

  async function logo(req: Request, path: string): Promise<Response> {
    const cache = await scope.caches.open(LOGO_CACHE);
    const hit = await cache.match(path);
    if (hit) return hit;
    const res = await scope.fetch(req);
    if (isStorable(res, 'logo')) {
      try {
        // Store only the bytes the address names: a portal or proxy that answers `200 image/png` with
        // another picture must not be remembered for a year under this address.
        const buf = await res.clone().arrayBuffer();
        if (buf.byteLength > LOGO_MAX_BYTES) return res;
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
        const hex = Array.from(digest, (x) => x.toString(16).padStart(2, '0')).join('');
        if (hex !== LOGO_PATH.exec(path)?.[1]) return res;
        await cache.put(path, res.clone());
        // A replaced logo leaves its old copy behind: keep the newest few only.
        const keys = await cache.keys();
        for (const old of keys.slice(0, Math.max(0, keys.length - LOGO_KEEP)))
          await cache.delete(old);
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
    e.waitUntil(
      cleanup()
        .then(() => purgeForeignPaths(scope.caches, foreign))
        .then(() => scope.clients.claim()),
    ),
  );
  scope.addEventListener('fetch', (e: FetchEventLike) => {
    const kind = routeOf(e.request, scope.location.origin, assets, foreign);
    if (kind === 'shell') e.respondWith(shell(e.request, e));
    else if (kind === 'asset') e.respondWith(asset(e.request, new URL(e.request.url).pathname));
    else if (kind === 'logo') e.respondWith(logo(e.request, new URL(e.request.url).pathname));
  });
}

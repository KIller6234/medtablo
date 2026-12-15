// Support for the `csp-zones` Playwright project (tasks R1.4f, R1.4g): the PRODUCTION builds of both
// SPAs (the cabinet under /organization/, the superadmin under /admin/) behind ONE origin, served by a
// tiny server that does what nginx does in production (deploy/nginx-site.conf): the zone CSP from
// `cspFor()`, `Cross-Origin-Opener-Policy: same-origin`, `X-Robots-Tag`, a `try_files` fallback to
// index.html inside each base, and a proxy of `/api/*` to the API of the e2e stack. Dev servers cannot
// stand in: Vite injects inline scripts and styles that the production policy forbids.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cspFor } from '../../apps/server/src/security-headers.js';
import { CABINET_BASE, SUPERADMIN_BASE } from './stack.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const HOST = '127.0.0.1';
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
};

type Zone = 'superadmin' | 'cabinet';

export interface CspOptions {
  apiUrl: string;
  /** The origin the API's CSRF check accepts for cabinet calls (PUBLIC_URL of the stack). */
  cabinetOrigin: string;
  /** The same for `/api/platform/*` (PLATFORM_ORIGINS of the stack). */
  platformOrigin: string;
  /** Test hook: replaces the policy of a zone (proves the spec notices a violation). */
  cspOverride?: Partial<Record<Zone, string>>;
}

export interface CspProxy {
  /** `http://127.0.0.1:<port>`, the one origin of both apps. */
  origin: string;
  cabinetUrl: string;
  platformUrl: string;
  close(): Promise<void>;
}

/** Builds one app into its own folder (no files in the repository). */
function build(app: 'admin' | 'superadmin', outDir: string): void {
  execFileSync(
    process.execPath,
    [
      path.join(root, 'node_modules/vite/bin/vite.js'),
      'build',
      '--outDir',
      outDir,
      '--emptyOutDir',
      '--logLevel',
      'error',
    ],
    {
      cwd: path.join(root, 'apps', app),
      stdio: ['ignore', 'inherit', 'inherit'],
      // The production base paths; nothing from the developer's shell (no VITE_CABINET_ORIGIN).
      env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'production' },
    },
  );
}

export async function startCspProxy(opts: CspOptions): Promise<CspProxy> {
  const work = mkdtempSync(path.join(tmpdir(), 'medtablo-e2e-csp-'));
  const dirs: Record<Zone, string> = {
    cabinet: path.join(work, 'organization'),
    superadmin: path.join(work, 'admin'),
  };
  try {
    build('admin', dirs.cabinet);
    build('superadmin', dirs.superadmin);
  } catch (err) {
    rmSync(work, { recursive: true, force: true });
    throw err;
  }
  const bases: Record<Zone, string> = { cabinet: CABINET_BASE, superadmin: SUPERADMIN_BASE };
  const apiTarget = new URL(opts.apiUrl);

  const zoneHeaders = (zone: Zone): Record<string, string> => ({
    'content-security-policy': opts.cspOverride?.[zone] ?? cspFor(zone),
    'cross-origin-opener-policy': 'same-origin',
    'x-robots-tag': 'noindex, nofollow, noarchive',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
  });

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const pathname = url.pathname;
    if (pathname.startsWith('/api/')) {
      const platform = pathname === '/api/platform' || pathname.startsWith('/api/platform/');
      const up = http.request(
        {
          host: apiTarget.hostname,
          port: apiTarget.port,
          path: req.url,
          method: req.method,
          headers: {
            ...req.headers,
            host: apiTarget.host,
            ...(req.headers.origin !== undefined
              ? { origin: platform ? opts.platformOrigin : opts.cabinetOrigin }
              : {}),
          },
        },
        (r) => {
          res.writeHead(r.statusCode ?? 502, r.headers);
          r.pipe(res);
        },
      );
      up.on('error', () => {
        if (!res.headersSent) res.writeHead(502);
        res.end();
      });
      req.pipe(up);
      return;
    }
    const zone = (Object.keys(bases) as Zone[]).find((z) => {
      const base = bases[z];
      return pathname === base.slice(0, -1) || pathname.startsWith(base);
    });
    // Deliberately no redirect and no answer outside the two bases: the old cabinet address does not exist.
    if (!zone) return void res.writeHead(404).end('not found');
    const rel = pathname.slice(bases[zone].length);
    if (rel.includes('..')) return void res.writeHead(400).end();
    let file = path.join(dirs[zone], rel);
    const isAsset = path.extname(rel) !== '';
    if (!existsSync(file) || !statSync(file).isFile()) {
      // try_files: a path without a file is an SPA route, a missing asset is a 404.
      if (isAsset) return void res.writeHead(404, zoneHeaders(zone)).end('not found');
      file = path.join(dirs[zone], 'index.html');
    }
    const hashed = rel.startsWith('assets/');
    res.writeHead(200, {
      ...zoneHeaders(zone),
      'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream',
      'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-store',
    });
    res.end(readFileSync(file));
  });

  await new Promise<void>((resolve) => server.listen(0, HOST, resolve));
  const origin = `http://${HOST}:${(server.address() as net.AddressInfo).port}`;
  return {
    origin,
    cabinetUrl: `${origin}${CABINET_BASE}`,
    platformUrl: `${origin}${SUPERADMIN_BASE}`,
    async close() {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      rmSync(work, { recursive: true, force: true });
    },
  };
}

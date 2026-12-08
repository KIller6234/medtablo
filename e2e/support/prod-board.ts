// Support for the `player-prod` Playwright project: the PRODUCTION build of the player (the service
// worker registers only in production builds, so the dev server cannot test offline start), served
// by a tiny static server that proxies `/api` and `/ws` to an API server, as nginx does in
// production. The API target can be switched (a stopped server answers 502 and refuses upgrades).
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const HOST = '127.0.0.1';
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
};

/** One build per stack (keyed by the player dev-server port); removed by the global teardown. */
export function prodPlayerDir(): string {
  const key = (process.env.E2E_PLAYER_URL ?? 'stack').replace(/\W+/g, '_');
  return path.join(tmpdir(), `medtablo-e2e-player-prod-${key}`);
}
export function removeProdPlayerBuild(): void {
  rmSync(prodPlayerDir(), { recursive: true, force: true });
}

/** Builds the player once per run (the next spec reuses the folder). Returns the folder. */
export function ensureProdPlayerBuild(): string {
  const dir = prodPlayerDir();
  if (existsSync(path.join(dir, 'sw.js')) && existsSync(path.join(dir, 'index.html'))) return dir;
  execFileSync('npx', ['vite', 'build', '--outDir', dir, '--emptyOutDir', '--logLevel', 'error'], {
    cwd: path.join(root, 'apps/player'),
    stdio: 'inherit',
  });
  return dir;
}

export interface BoardServer {
  /** `http://localhost:<port>`: `localhost` is a secure context, so the worker registers. */
  url: string;
  /** Where `/api` and `/ws` go now (`null` = nowhere: 502 / refused upgrade). */
  setApi(origin: string | null): void;
  /**
   * Cuts every open connection, WebSockets included (`context.setOffline` leaves an established
   * socket alive, a real outage does not).
   */
  drop(): void;
  /** What `/sw.js` answers (a test swaps it to emulate a new deploy or the kill switch). */
  setSw(file: 'sw.js' | 'sw-kill.js', suffix?: string): void;
  close(): Promise<void>;
}

/**
 * `apiOrigin`: where the proxy starts. `wsOrigin`: the Origin header put on the upgrade towards the
 * API, on HTTP too (the browser sends the board's own origin, which the temporary API does not list; nginx in
 * production passes the real one and the API lists the public URL).
 */
export async function startBoardServer(opts: {
  apiOrigin: string | null;
  wsOrigin: string;
}): Promise<BoardServer> {
  const dist = ensureProdPlayerBuild();
  let api = opts.apiOrigin;
  let swFile = 'sw.js';
  let swSuffix = '';
  const sockets = new Set<Duplex>();
  const track = (s: Duplex) => {
    sockets.add(s);
    s.once('close', () => sockets.delete(s));
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname.startsWith('/api/')) {
      if (!api) return void res.writeHead(502).end('api down');
      const t = new URL(api);
      const up = http.request(
        {
          host: t.hostname,
          port: t.port,
          path: req.url,
          method: req.method,
          headers: {
            ...req.headers,
            host: t.host,
            ...(req.headers.origin !== undefined ? { origin: opts.wsOrigin } : {}),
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
    let file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (file === 'sw.js') file = swFile;
    const full = path.join(dist, file);
    if (file.includes('..') || !existsSync(full) || !statSync(full).isFile()) {
      res.writeHead(404).end('not found');
      return;
    }
    const hashed = file.startsWith('assets/');
    res.writeHead(200, {
      'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream',
      'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    res.end(
      Buffer.concat([readFileSync(full), Buffer.from(url.pathname === '/sw.js' ? swSuffix : '')]),
    );
  });
  server.on('connection', track);

  server.on('upgrade', (req, socket, head) => {
    track(socket);
    if (!api || !req.url?.startsWith('/ws/')) return void socket.destroy();
    const t = new URL(api);
    const up = http.request({
      host: t.hostname,
      port: t.port,
      path: req.url,
      method: 'GET',
      headers: { ...req.headers, host: t.host, origin: opts.wsOrigin },
    });
    up.on('upgrade', (res, upSocket, upHead) => {
      track(upSocket);
      const lines = [`HTTP/1.1 101 ${res.statusMessage ?? 'Switching Protocols'}`];
      for (let i = 0; i < res.rawHeaders.length; i += 2)
        lines.push(`${res.rawHeaders[i]}: ${res.rawHeaders[i + 1]}`);
      socket.write(lines.join('\r\n') + '\r\n\r\n');
      if (upHead.length) socket.write(upHead);
      if (head.length) upSocket.write(head);
      upSocket.pipe(socket);
      socket.pipe(upSocket);
      upSocket.on('error', () => socket.destroy());
      socket.on('error', () => upSocket.destroy());
      upSocket.on('close', () => socket.destroy());
      socket.on('close', () => upSocket.destroy());
    });
    up.on('response', () => socket.destroy()); // refused (not a 101)
    up.on('error', () => socket.destroy());
    up.end();
  });

  await new Promise<void>((r) => server.listen(0, HOST, r));
  const port = (server.address() as net.AddressInfo).port;
  return {
    url: `http://localhost:${port}`,
    setApi: (o) => void (api = o),
    drop() {
      for (const s of sockets) s.destroy();
    },
    setSw(file, suffix = '') {
      swFile = file;
      swSuffix = suffix;
    },
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise((r) => server.close(r));
    },
  };
}

// ---------------------------------------------------------------------------------------------
// An API server of the spec's own (so a spec can restart it), on the stack's database.

export interface OwnApi {
  /** `http://127.0.0.1:<port>`; also the PUBLIC_URL (so it is the Origin of admin API calls). */
  url: string;
  start(): Promise<void>;
  /** SIGTERM (a graceful stop: sockets get 1001) and wait for the exit. */
  stop(): Promise<void>;
  /** SIGKILL: the process vanishes (a crash / power cut). */
  kill(): Promise<void>;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, HOST, () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

export async function createOwnApi(): Promise<OwnApi> {
  const port = await freePort();
  const url = `http://${HOST}:${port}`;
  let child: ChildProcess | null = null;
  const exit = (c: ChildProcess) =>
    new Promise<void>((resolve) => {
      if (c.exitCode !== null || c.signalCode !== null) return resolve();
      const t = setTimeout(() => c.kill('SIGKILL'), 8_000);
      c.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
  const api: OwnApi = {
    url,
    async start() {
      const c = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/index.ts'], {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          NODE_ENV: 'development',
          DATABASE_URL: process.env.E2E_DATABASE_URL,
          LOG_LEVEL: 'warn',
          PORT: String(port),
          HOST,
          PUBLIC_URL: url,
          CORS_ORIGINS: url,
          SESSION_SECRET: 'e2e-own-api-secret-e2e-own-api-secret-0123456789',
        },
        stdio: ['ignore', 'ignore', 'inherit'],
      });
      child = c;
      const deadline = Date.now() + 60_000;
      for (;;) {
        if (c.exitCode !== null || c.signalCode !== null) throw new Error('own API exited');
        try {
          const r = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1_500) });
          if (r.status < 500) return;
        } catch {
          /* not up yet */
        }
        if (Date.now() > deadline) throw new Error('own API did not start');
        await new Promise((r) => setTimeout(r, 200));
      }
    },
    async stop() {
      if (!child) return;
      child.kill('SIGTERM');
      await exit(child);
    },
    async kill() {
      if (!child) return;
      child.kill('SIGKILL');
      await exit(child);
    },
  };
  return api;
}

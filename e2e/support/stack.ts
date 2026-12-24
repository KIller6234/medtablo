// Temporary full stack for the E2E run: embedded Postgres + API server + admin, superadmin and
// player dev servers, all on free loopback ports. Everything is stopped and deleted by `stop()`.
// E2E_API_PORT / E2E_SUPERADMIN_PORT pin those two ports; E2E_APPS=superadmin starts neither the
// admin nor the player (a quick run of the superadmin specs).
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const HOST = '127.0.0.1';
export const CABINET_BASE = '/organization/';
export const SUPERADMIN_BASE = '/admin/';
export const ADMIN_LOGIN = 'admin';
export const ADMIN_PASSWORD = 'e2e-Password-12345';
export const PLATFORM_KEY_SECRET = 'e2e-platform-key-e2e-platform-key-0123456789';

export interface Stack {
  /** Origins of the dev servers (what the server's CORS/CSRF checks and the API calls use). */
  adminUrl: string;
  playerUrl: string;
  superadminUrl: string;
  /** Where the pages live (ADR 0027): the cabinet under `/organization/`, the superadmin under `/admin/`. */
  cabinetUrl: string;
  platformUrl: string;
  /** The API server itself (no dev proxy in between), for checks of its raw answers. */
  apiUrl: string;
  databaseUrl: string;
  stop: () => Promise<void>;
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

async function waitFor(url: string, child: ChildProcess, what: string): Promise<void> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error(`${what} exited (code ${child.exitCode}, signal ${child.signalCode})`);
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (res.status < 500) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${what} did not become ready at ${url}`);
}

function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const kill = setTimeout(() => child.kill('SIGKILL'), 8_000);
    child.once('exit', () => {
      clearTimeout(kill);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

export async function startStack(): Promise<Stack> {
  const children: ChildProcess[] = [];
  const cleanups: (() => Promise<void>)[] = [];
  const stop = async () => {
    await Promise.all(children.map(stopChild));
    for (const c of cleanups.reverse()) await c().catch(() => {});
  };
  try {
    const { default: EmbeddedPostgres } = await import('embedded-postgres');
    const dir = mkdtempSync(path.join(tmpdir(), 'medtablo-e2e-pg-'));
    const pgPort = await freePort();
    const pg = new EmbeddedPostgres({
      databaseDir: dir,
      user: 'medtablo',
      password: 'medtablo',
      port: pgPort,
      persistent: false,
      onLog: () => {},
      onError: (e) => console.error(String(e)),
    });
    let started = false;
    cleanups.push(async () => {
      try {
        if (started) await pg.stop();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
    await pg.initialise();
    await pg.start();
    started = true;
    await pg.createDatabase('medtablo_e2e');
    const databaseUrl = `postgresql://medtablo:medtablo@${HOST}:${pgPort}/medtablo_e2e`;

    const pinned = (name: string) => Number(process.env[name]) || freePort();
    const [apiPort, adminPort, playerPort, superadminPort] = await Promise.all([
      pinned('E2E_API_PORT'),
      freePort(),
      freePort(),
      pinned('E2E_SUPERADMIN_PORT'),
    ]);
    const superadminUrl = `http://${HOST}:${superadminPort}`;
    const boardApps = process.env.E2E_APPS !== 'superadmin';
    const apiUrl = `http://${HOST}:${apiPort}`;
    const adminUrl = `http://${HOST}:${adminPort}`;
    const playerUrl = `http://${HOST}:${playerPort}`;

    // A clean environment: nothing from the developer's .env or shell leaks into the stack.
    const baseEnv: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      NODE_ENV: 'development',
      QUEUE_ALLOW_LOCAL: 'true',
      DATABASE_URL: databaseUrl,
      SEED_ADMIN_PASSWORD: ADMIN_PASSWORD,
      LOG_LEVEL: 'warn',
    };

    try {
      execFileSync(
        process.execPath,
        [path.join(root, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'],
        { cwd: root, stdio: ['ignore', 'ignore', 'pipe'], env: baseEnv },
      );
    } catch (err) {
      // Show why the migration failed (the stdio is piped, so the error carries stderr).
      const stderr = (err as { stderr?: Buffer }).stderr?.toString().trim();
      throw new Error(`prisma migrate deploy failed in the e2e stack:\n${stderr ?? String(err)}`, {
        cause: err,
      });
    }
    execFileSync(process.execPath, ['--import', 'tsx', 'e2e/support/seed-empty.ts'], {
      cwd: root,
      stdio: 'inherit',
      env: baseEnv,
    });

    // The API reads the built page of the website widget when it starts (ADR 0040).
    execFileSync(
      process.execPath,
      [
        path.join(root, 'node_modules/vite/bin/vite.js'),
        'build',
        '-c',
        'vite.widget.config.ts',
        '--logLevel',
        'error',
      ],
      {
        cwd: path.join(root, 'apps/player'),
        stdio: ['ignore', 'inherit', 'inherit'],
        env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'production' },
      },
    );

    const run = (args: string[], env: NodeJS.ProcessEnv) => {
      const child = spawn(process.execPath, args, {
        cwd: root,
        env: { ...baseEnv, ...env },
        stdio: ['ignore', 'inherit', 'inherit'],
      });
      children.push(child);
      return child;
    };

    const server = run(['--import', 'tsx', 'apps/server/src/index.ts'], {
      PORT: String(apiPort),
      HOST,
      PUBLIC_URL: adminUrl,
      // Where the superadmin sends support tickets (А1): the cabinet, not its own host.
      CABINET_ORIGIN: adminUrl,
      CORS_ORIGINS: `${adminUrl},${playerUrl}`,
      SESSION_SECRET: 'e2e-session-secret-e2e-session-secret-0123456789',
      PLATFORM_KEY_SECRET,
      PLATFORM_ORIGINS: superadminUrl,
    });
    // Vite resolves its config from the cwd, so each app is started from its own folder.
    const viteIn = (app: string, port: number) => {
      const child = spawn(
        process.execPath,
        [
          path.join(root, 'node_modules/vite/bin/vite.js'),
          '--host',
          HOST,
          '--port',
          String(port),
          '--strictPort',
        ],
        {
          cwd: path.join(root, 'apps', app),
          env: {
            ...baseEnv,
            MEDTABLO_API_ORIGIN: apiUrl,
            VITE_CABINET_ORIGIN: adminUrl,
            // The template preview of the cabinet opens the board, which has its own port here (ADR 0055).
            VITE_PLAYER_ORIGIN: playerUrl,
          },
          stdio: ['ignore', 'ignore', 'inherit'],
        },
      );
      children.push(child);
      return child;
    };
    const apps: [string, string, number][] = [
      ['superadmin', `${superadminUrl}${SUPERADMIN_BASE}`, superadminPort],
    ];
    if (boardApps) {
      apps.push(
        ['admin', `${adminUrl}${CABINET_BASE}`, adminPort],
        ['player', playerUrl, playerPort],
      );
    }
    const servers = apps.map(([app, url, port]) => ({ app, url, child: viteIn(app, port) }));

    await Promise.all([
      waitFor(`${apiUrl}/api/health`, server, 'server'),
      ...servers.map((s) => waitFor(s.url, s.child, `${s.app} dev server`)),
    ]);
    const cabinetUrl = `${adminUrl}${CABINET_BASE}`;
    const platformUrl = `${superadminUrl}${SUPERADMIN_BASE}`;
    return {
      adminUrl,
      playerUrl,
      superadminUrl,
      cabinetUrl,
      platformUrl,
      apiUrl,
      databaseUrl,
      stop,
    };
  } catch (err) {
    await stop();
    throw err;
  }
}

// An isolated instance of the PRODUCTION server build for the load script: its own embedded
// Postgres (temporary folder), free loopback ports, demo seed, a throw-away password, no Ukraine
// Alarm token. Nothing from the developer's .env or shell reaches the children.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const HOST = '127.0.0.1';
const BUNDLE = 'apps/server/dist/index.js';

export interface LoadStack {
  url: string;
  password: string;
  /** Resident memory of the server process, MB (null when /proc is not there). */
  rssMb(): number | null;
  /** SIGTERM, stay down for `outageMs`, start again on the same port. */
  restart(outageMs: number): Promise<void>;
  /** Every JSON log line of every server process so far, tagged with the process number. */
  logs(): { run: number; line: Record<string, unknown> }[];
  stop(): Promise<void>;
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

function exited(c: ChildProcess): Promise<void> {
  if (c.exitCode !== null || c.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const kill = setTimeout(() => c.kill('SIGKILL'), 15_000);
    c.once('exit', () => {
      clearTimeout(kill);
      resolve();
    });
  });
}

export async function startLoadStack(): Promise<LoadStack> {
  if (!existsSync(path.join(root, BUNDLE)))
    throw new Error(`${BUNDLE} is missing: run "npm run build" first`);
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const dir = mkdtempSync(path.join(tmpdir(), 'medtablo-load-'));
  const pgPort = await freePort();
  const pg = new EmbeddedPostgres({
    databaseDir: path.join(dir, 'pg'),
    user: 'medtablo',
    password: 'medtablo',
    port: pgPort,
    persistent: false,
    onLog: () => {},
    onError: (e) => console.error(String(e)),
  });
  let pgStarted = false;
  let server: ChildProcess | null = null;
  let run = 0;
  const logFiles: string[] = [];

  const stop = async () => {
    if (server) {
      server.kill('SIGTERM');
      await exited(server);
    }
    try {
      // Ctrl+C reaches Postgres too. `stop()` waits for an 'exit' event, which never comes again for
      // a process that is already gone: Node would then end quietly, leaving the temporary folder.
      const child = (pg as unknown as { process?: ChildProcess }).process;
      if (pgStarted && child?.exitCode === null && child.signalCode === null) await pg.stop();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  try {
    await pg.initialise();
    await pg.start();
    pgStarted = true;
    await pg.createDatabase('medtablo_load');

    const password = `load-${randomBytes(12).toString('hex')}`;
    const port = await freePort();
    const url = `http://${HOST}:${port}`;
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      DATABASE_URL: `postgresql://medtablo:medtablo@${HOST}:${pgPort}/medtablo_load`,
      SEED_ADMIN_PASSWORD: password,
    };
    execFileSync(
      process.execPath,
      [path.join(root, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'],
      { cwd: root, env, stdio: ['ignore', 'ignore', 'inherit'] },
    );
    execFileSync(process.execPath, ['--import', 'tsx', 'apps/server/src/seed-cli.ts'], {
      cwd: root,
      env,
      stdio: ['ignore', 'ignore', 'inherit'],
    });

    const serverEnv: NodeJS.ProcessEnv = {
      ...env,
      NODE_ENV: 'production',
      HOST,
      PORT: String(port),
      PUBLIC_URL: url,
      SESSION_SECRET: randomBytes(32).toString('hex'),
      LOG_LEVEL: 'info',
    };
    const start = async () => {
      const file = path.join(dir, `server-${++run}.log`);
      logFiles.push(file);
      const out = createWriteStream(file);
      const child = spawn(process.execPath, ['--enable-source-maps', BUNDLE], {
        cwd: root,
        env: serverEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child.stdout.pipe(out);
      child.stderr.on('data', (d: Buffer) => process.stderr.write(d));
      server = child;
      const deadline = Date.now() + 60_000;
      for (;;) {
        if (child.exitCode !== null || child.signalCode !== null) throw new Error('server exited');
        try {
          const r = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1_500) });
          if (r.ok) return;
        } catch {
          // not up yet
        }
        if (Date.now() > deadline) throw new Error('server did not start');
        await new Promise((r) => setTimeout(r, 100));
      }
    };
    await start();

    return {
      url,
      password,
      rssMb() {
        try {
          const status = readFileSync(`/proc/${server?.pid}/status`, 'utf8');
          const kb = /VmRSS:\s+(\d+) kB/.exec(status)?.[1];
          return kb ? Number(kb) / 1024 : null;
        } catch {
          return null;
        }
      },
      async restart(outageMs) {
        server?.kill('SIGTERM');
        if (server) await exited(server);
        await new Promise((r) => setTimeout(r, outageMs));
        await start();
      },
      logs() {
        return logFiles.flatMap((file, i) =>
          readFileSync(file, 'utf8')
            .split('\n')
            .filter((l) => l.startsWith('{'))
            .map((l) => ({ run: i + 1, line: JSON.parse(l) as Record<string, unknown> })),
        );
      },
      stop,
    };
  } catch (err) {
    await stop();
    throw err;
  }
}

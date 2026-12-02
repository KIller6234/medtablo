// Dev database wrapper around embedded-postgres (ADR 0002).
// Usage: node scripts/db.mjs start|stop|status|run
// `start` spawns a detached background process (`run`) and writes a pid file.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataRoot = path.join(root, '.data');
// Postgres needs chmod 0700 on its data dir, which fails on WSL drvfs mounts (/mnt/<drive>/...).
// There we fall back to a dir in $HOME; override anywhere with MEDTABLO_PG_DIR.
const onDrvfs = /^\/mnt\/[a-z]\//.test(root);
const dataDir =
  process.env.MEDTABLO_PG_DIR ??
  (onDrvfs ? path.join(homedir(), '.local/share/medtablo/pg') : path.join(dataRoot, 'pg'));
const pidFile = path.join(dataRoot, 'pg.pid');
const logFile = path.join(dataRoot, 'pg.log');
const PORT = 54329;
const USER = 'medtablo';
const DB = 'medtablo';
// Dev-only credentials of a local, loopback-bound database; not a secret.
const PASSWORD = 'medtablo';

function isPortOpen() {
  return new Promise((resolve) => {
    const s = net.connect({ port: PORT, host: '127.0.0.1' });
    s.once('connect', () => (s.destroy(), resolve(true)));
    s.once('error', () => resolve(false));
  });
}

function readPid() {
  if (!existsSync(pidFile)) return null;
  const pid = Number(readFileSync(pidFile, 'utf8').trim());
  if (!pid) return null;
  try {
    process.kill(pid, 0);
    return pid;
  } catch {
    rmSync(pidFile, { force: true });
    return null;
  }
}

async function run() {
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  mkdirSync(path.dirname(dataDir), { recursive: true });
  const fresh = !existsSync(path.join(dataDir, 'PG_VERSION'));
  const pg = new EmbeddedPostgres({
    databaseDir: dataDir,
    user: USER,
    password: PASSWORD,
    port: PORT,
    persistent: true,
    onLog: () => {},
    onError: (e) => console.error(String(e)),
  });
  if (fresh) await pg.initialise();
  await pg.start();
  if (fresh) await pg.createDatabase(DB);
  writeFileSync(pidFile, String(process.pid));
  const shutdown = async () => {
    try {
      await pg.stop();
    } finally {
      rmSync(pidFile, { force: true });
      process.exit(0);
    }
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  setInterval(() => {}, 1 << 30); // keep alive
}

async function start() {
  if (readPid() || (await isPortOpen())) {
    console.log(`db: already running on port ${PORT}`);
    return;
  }
  mkdirSync(dataRoot, { recursive: true });
  const out = openSync(logFile, 'a');
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'run'], {
    detached: true,
    stdio: ['ignore', out, out],
    cwd: root,
  });
  child.unref();
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (await isPortOpen()) {
      console.log(`db: started on port ${PORT} (data: ${dataDir}, log: .data/pg.log)`);
      return;
    }
    try {
      process.kill(child.pid, 0);
    } catch {
      break;
    }
  }
  try {
    process.kill(child.pid);
  } catch {
    // already gone
  }
  console.error(`db: failed to start, see ${logFile}`);
  process.exit(1);
}

async function stop() {
  const pid = readPid();
  if (!pid) {
    console.log('db: not running');
    return;
  }
  process.kill(pid, 'SIGTERM');
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (!readPid()) {
      console.log('db: stopped');
      return;
    }
  }
  console.error('db: did not stop in 30 s');
  process.exit(1);
}

async function status() {
  const pid = readPid();
  const open = await isPortOpen();
  console.log(open ? `db: running on port ${PORT}${pid ? ` (pid ${pid})` : ''}` : 'db: stopped');
  process.exit(open ? 0 : 3);
}

const cmd = process.argv[2];
const handlers = { start, stop, status, run };
if (!handlers[cmd]) {
  console.error('usage: node scripts/db.mjs start|stop|status');
  process.exit(2);
}
await handlers[cmd]();

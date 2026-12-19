// Server bundle smoke test, run after `npm run build` (check:bundles). Regression guard for
// ERR_MODULE_NOT_FOUND on the VPS: the built apps/server/dist/index.js must load, pass the
// production config check and reach listen(). The same entry point as systemd (deploy/medtablo.service).
// A dummy DATABASE_URL points at a closed port: /api/health must answer 503 (db down), which still
// proves the whole module graph (shared, JSON imports, prisma client, argon2) was imported.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('../apps/server/dist/index.js', import.meta.url));
const cwd = fileURLToPath(new URL('..', import.meta.url));
if (!existsSync(entry)) {
  console.error('server bundle: apps/server/dist/index.js not found. Run "npm run build" first.');
  process.exit(1);
}

// The owner's tools are further entries of the same build: without arguments each must load all
// its imports and answer with the usage line (exit code 2), touching no database.
for (const name of [
  'reset-password.js',
  'platform-create-user.js',
  'platform-recover.js',
  'create-superadmin.js',
  'create-organization.js',
  'send-test-mail.js',
  'migrate-existing-org.js',
]) {
  const tool = fileURLToPath(new URL(`../apps/server/dist/${name}`, import.meta.url));
  const usage = spawnSync(process.execPath, [tool], {
    cwd,
    env: { PATH: process.env.PATH },
    encoding: 'utf8',
    timeout: 20_000,
  });
  if (usage.status !== 2) {
    console.error(`server bundle: ${name} did not start.\n${(usage.stderr ?? '').trim()}`);
    process.exit(1);
  }
}

const port = await new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => {
    const { port: p } = s.address();
    s.close(() => resolve(p));
  });
});

// No real values go into the child's environment: everything below is a dummy, nothing is read
// from the developer's shell or .env, and no secret can end up in the output.
const child = spawn(process.execPath, [entry], {
  cwd,
  env: {
    PATH: process.env.PATH,
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: String(port),
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgresql://smoke:smoke@127.0.0.1:1/smoke',
    SESSION_SECRET: 'smoke-test-secret-smoke-test-secret-0123456789',
    PUBLIC_URL: 'http://127.0.0.1',
  },
  stdio: ['ignore', 'ignore', 'pipe'],
});
let stderr = '';
child.stderr.on('data', (d) => (stderr += d));

let exited = false;
child.once('exit', () => (exited = true));

// Never leave the child behind, whatever happens to this script.
const killChild = () => {
  if (!exited) child.kill('SIGKILL');
};
process.on('exit', killChild);
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    killChild();
    process.exit(1);
  });
}

let ok = false;
try {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline && !exited) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
        signal: AbortSignal.timeout(3_000),
      });
      // 200 (db up) or 503 (db down) both mean our server is serving; the body must be ours.
      const body = await res.json().catch(() => null);
      // The child must still be the process we spawned (a foreign listener on the port
      // cannot make the check pass).
      const mine = !exited && child.exitCode === null && child.pid !== undefined;
      if (
        mine &&
        (res.status === 200 || res.status === 503) &&
        body &&
        (body.status === 'ok' || body.status === 'degraded')
      ) {
        ok = true;
        break;
      }
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
} finally {
  if (!exited) {
    child.kill('SIGTERM');
    await new Promise((r) => {
      const t = setTimeout(() => (child.kill('SIGKILL'), r()), 5_000);
      child.once('exit', () => (clearTimeout(t), r()));
    });
  }
}
if (!ok) {
  console.error(`server bundle: apps/server/dist/index.js did not start.\n${stderr.trim()}`);
  process.exit(1);
}
console.log('server bundle: starts and answers /api/health');

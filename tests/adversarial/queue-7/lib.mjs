// Adversarial harness for tasks 7.1-7.3 against the BUILT server (apps/server/dist/index.js).
// Run: npm run build -w apps/server && node --import tsx tests/adversarial/queue-7/<scenario>.mjs
// Network scenarios use QUEUE_ALLOW_LOCAL=true (http + loopback + any port + dev mock; the server
// refuses to boot with it in production). ssrf.mjs verifies the strict/production gating.
// Embedded Postgres in a tmp dir; a fake customer queue API on 127.0.0.1.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, createWriteStream, readFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Buffer } from 'node:buffer';
import zlib from 'node:zlib';
import { setInterval, clearInterval, setTimeout } from 'node:timers';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const HOST = '127.0.0.1';
export const PASS = 'adversarial-Password-12345';
export const KEY_A = 'KEYA-secret-9f8e7d6c5b4a3210-ZZ';
export const KEY_B = 'KEYB-secret-0a1b2c3d4e5f6789-QQ';

let failed = 0;
let total = 0;
export function check(name, cond, extra = '') {
  total++;
  if (!cond) failed++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  <<< ' + extra}`);
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function waitFor(fn, timeoutMs, what, stepMs = 250) {
  const end = Date.now() + timeoutMs;
  let last;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await sleep(stepMs);
  }
  throw new Error(`timeout waiting for ${what} (last: ${JSON.stringify(last)?.slice(0, 300)})`);
}
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, HOST, () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

/** A fake customer queue system. `routes[path]` = { mode, body, ... } (mutable by the test). */
export async function startFakeQueue() {
  const hits = []; // { at, path, auth, url }
  const routes = {};
  const sockets = new Set();
  const srv = http.createServer((req, res) => {
    const p = req.url.split('?')[0];
    hits.push({ at: Date.now(), path: p, url: req.url, auth: req.headers.authorization ?? null });
    const r = routes[p] ?? { mode: 'json', body: [] };
    switch (r.mode) {
      case 'status':
        res.writeHead(r.status, { 'content-type': 'application/json', ...(r.headers ?? {}) });
        return res.end(r.text ?? '{"err":"UPSTREAM-SECRET-TEXT"}');
      case 'redirect':
        res.writeHead(302, { location: r.location });
        return res.end();
      case 'hang':
        return; // never answers
      case 'trickle': {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.write('[');
        const t = setInterval(() => res.write(' '), 500);
        res.on('close', () => clearInterval(t));
        return;
      }
      case 'garbage':
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end('{"oops": ');
      case 'html':
        res.writeHead(200, { 'content-type': 'text/html' });
        return res.end('<html>[]</html>');
      case 'huge':
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ pad: 'x'.repeat(3 * 1024 * 1024) }));
      case 'huge_chunked': {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.write('[');
        const t = setInterval(() => res.write(' '.repeat(100000)), 5);
        res.on('close', () => clearInterval(t));
        return;
      }
      case 'gzip': {
        const gz = zlib.gzipSync(Buffer.from('"' + 'R'.repeat(50 * 1024 * 1024) + '"'), {
          level: 9,
        });
        res.writeHead(200, {
          'content-type': 'application/json',
          'content-encoding': 'gzip',
          'content-length': gz.length,
        });
        return res.end(gz);
      }
      case 'drop':
        return req.socket.destroy();
      default:
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(typeof r.body === 'function' ? r.body() : r.body));
    }
  });
  srv.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise((r) => srv.listen(0, HOST, r));
  const port = srv.address().port;
  return {
    port,
    base: `http://${HOST}:${port}`,
    hits,
    routes,
    count: (p, since = 0) => hits.filter((h) => h.path === p && h.at >= since).length,
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise((r) => srv.close(r));
    },
  };
}

export async function startEnv(opts = {}) {
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const dir = mkdtempSync(path.join(tmpdir(), 'medtablo-adv7-'));
  const pgPort = await freePort();
  const pg = new EmbeddedPostgres({
    databaseDir: path.join(dir, 'pg'),
    user: 'medtablo',
    password: 'medtablo',
    port: pgPort,
    persistent: false,
    onLog: () => {},
    onError: () => {},
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('adv');
  const databaseUrl = `postgresql://medtablo:medtablo@${HOST}:${pgPort}/adv`;
  const baseEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    DATABASE_URL: databaseUrl,
    SEED_ADMIN_PASSWORD: PASS,
  };
  execFileSync(
    process.execPath,
    [path.join(root, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'],
    { cwd: root, stdio: 'ignore', env: { ...baseEnv, NODE_ENV: 'development' } },
  );
  const fake = await startFakeQueue();
  const apiPort = await freePort();
  const apiUrl = `http://${HOST}:${apiPort}`;
  const logFile = path.join(dir, 'server.log');
  let child = null;
  const env = {
    ...baseEnv,
    NODE_ENV: opts.nodeEnv ?? 'development',
    HOST,
    PORT: String(apiPort),
    PUBLIC_URL: apiUrl,
    SESSION_SECRET: 'adversarial-session-secret-0123456789-0123456789',
    QUEUE_KEY_SECRET: 'adversarial-queue-secret-0123456789-0123456789',
    // The documented seam for network scenarios: http + loopback + dev mock (refused in production).
    ...(opts.allowLocal === false ? {} : { QUEUE_ALLOW_LOCAL: 'true' }),
    LOG_LEVEL: 'debug',
    ...(opts.env ?? {}),
  };
  const ctl = {
    dir,
    apiUrl,
    fake,
    databaseUrl,
    logFile,
    env,
    async startServer(extra = {}) {
      const out = createWriteStream(logFile, { flags: 'a' });
      child = spawn(process.execPath, ['--enable-source-maps', 'apps/server/dist/index.js'], {
        cwd: root,
        env: { ...env, ...extra },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child.stdout.pipe(out);
      child.stderr.pipe(out);
      child.exited = new Promise((r) => child.once('exit', (c, s) => r({ c, s })));
      await waitFor(
        async () => (await fetch(`${apiUrl}/api/health`)).status < 500,
        30000,
        'server up',
      );
      return child;
    },
    async stopServer(sig = 'SIGTERM') {
      if (!child) return;
      child.kill(sig);
      await child.exited;
      child = null;
    },
    logs: () => readFileSync(logFile, 'utf8'),
    async cleanup() {
      await ctl.stopServer('SIGKILL').catch(() => {});
      await fake.close().catch(() => {});
      await pg.stop().catch(() => {});
      rmSync(dir, { recursive: true, force: true });
    },
  };
  ctl.prismaInit = async () => {
    const { createPrisma } = await import(path.join(root, 'apps/server/src/db.ts'));
    process.env.DATABASE_URL = databaseUrl;
    ctl.db = createPrisma();
    return ctl.db;
  };
  return ctl;
}

/** Demo org (org_demo, admin/…) with floors + doctors, org_b, extra users. Needs ctl.db. */
export async function seed(ctl) {
  const { seedDatabase } = await import(path.join(root, 'apps/server/src/seed.ts'));
  const argon2 = (await import(path.join(root, 'node_modules/argon2/argon2.cjs'))).default;
  await seedDatabase(ctl.db, { adminPassword: PASS });
  await ctl.db.organization.create({ data: { id: 'org_b', name: 'Clinic B', region: 3 } });
  const hash = await argon2.hash(PASS, { type: argon2.argon2id });
  const mk = (login, org, role) =>
    ctl.db.user.create({
      data: { login, organizationId: org, passwordHash: hash, role, name: login },
    });
  await mk('editor_a', 'org_demo', 'editor');
  await mk('viewer_a', 'org_demo', 'viewer');
  await mk('admin_b', 'org_b', 'admin');
  await mk('editor_b', 'org_b', 'editor');
}

export async function login(ctl, user) {
  const r = await fetch(`${ctl.apiUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ctl.apiUrl },
    body: JSON.stringify({ login: user, password: PASS }),
  });
  if (r.status !== 200) throw new Error(`login ${user}: ${r.status} ${await r.text()}`);
  const c = r.headers
    .getSetCookie()
    .map((x) => x.split(';')[0])
    .join('; ');
  return {
    cookie: c,
    async call(method, p, body, { origin = ctl.apiUrl, raw, headers = {} } = {}) {
      const h = { cookie: c, ...headers };
      if (origin !== null) h.origin = origin;
      if (body !== undefined) h['content-type'] = 'application/json';
      const res = await fetch(`${ctl.apiUrl}${p}`, {
        method,
        headers: h,
        body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
      });
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* not json */
      }
      return { status: res.status, json, text, headers: res.headers };
    },
  };
}

export async function pairScreen(ctl, adminSession, name, floorId) {
  const r = await fetch(`${ctl.apiUrl}/api/player/pair/request`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client: 'browser', v: 'adv-1' }),
  });
  const { code, token } = await r.json();
  const p = await adminSession.call('POST', '/api/screens/pair', { code, name, floorId });
  if (p.status !== 201) throw new Error('pair failed ' + p.status + p.text);
  return {
    token,
    async state(etag) {
      const res = await fetch(`${ctl.apiUrl}/api/player/state`, {
        headers: { authorization: `Bearer ${token}`, ...(etag ? { 'if-none-match': etag } : {}) },
      });
      const t = await res.text();
      return {
        status: res.status,
        etag: res.headers.get('etag'),
        json: t ? JSON.parse(t) : null,
        text: t,
      };
    },
  };
}

export async function openWs(ctl, token) {
  const ws = new globalThis.WebSocket(ctl.apiUrl.replace('http', 'ws') + '/ws/player', {
    headers: { origin: ctl.apiUrl },
  });
  const msgs = [];
  ws.addEventListener('message', (e) =>
    msgs.push({ at: Date.now(), ...JSON.parse(String(e.data)) }),
  );
  await new Promise((res, rej) => {
    ws.addEventListener('open', res);
    ws.addEventListener('error', rej);
  });
  ws.send(JSON.stringify({ type: 'auth', token }));
  await waitFor(() => msgs.some((m) => m.type === 'hello'), 5000, 'ws hello', 100);
  return { msgs, changed: () => msgs.filter((m) => m.type === 'changed'), close: () => ws.close() };
}

export const QUEUE_BASE = {
  enabled: true,
  intervalSec: 5,
  listField: '',
  ticketField: 'ticket',
  cabinetField: 'cabinet',
};

export function finish(ctl) {
  console.log(`\nSUMMARY: ${total - failed} passed, ${failed} failed`);
  return ctl.cleanup().then(() => process.exit(failed ? 1 : 0));
}

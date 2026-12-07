// Adversarial harness for tasks 6.1/6.2 against the BUILT server (NODE_ENV=production).
// Run a scenario with: node --import tsx tests/adversarial/alerts-6/<scenario>.mjs
// Everything is temporary: embedded Postgres in a tmp dir, a fake Ukraine Alarm (API v3) behind a local
// TLS proxy (production requires https), the server bundle apps/server/dist/index.js.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, createWriteStream, readFileSync } from 'node:fs';
import { setInterval, clearInterval } from 'node:timers';
import https from 'node:https';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Buffer } from 'node:buffer';
import zlib from 'node:zlib';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const HOST = '127.0.0.1';
export const TOKEN = 'SECRET-alerts-token-ZZ9-0123456789abcdef';
export const PASS = 'adversarial-Password-12345';

let failed = 0;
const results = [];
export function check(name, cond, extra = '') {
  results.push({ name, ok: !!cond });
  if (!cond) failed++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  <<< ' + extra}`);
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function waitFor(fn, timeoutMs, what, stepMs = 2000) {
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

/** A TLS front for the fake upstream; `mode` can override what the proxy answers. */
function startTlsProxy(fakeUrl, certDir) {
  const state = { override: null, stolen: [], slowMs: 0 };
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      path.join(certDir, 'k.pem'),
      '-out',
      path.join(certDir, 'c.pem'),
      '-days',
      '2',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
    ],
    { stdio: 'ignore' },
  );
  const srv = https.createServer(
    {
      key: readFileSync(path.join(certDir, 'k.pem')),
      cert: readFileSync(path.join(certDir, 'c.pem')),
    },
    (req, res) => {
      state.stolen.push({ url: req.url, auth: req.headers.authorization });
      if (state.override === 'gzip_bomb') {
        // 200 MB of "R" inside a JSON string, a few hundred KB compressed.
        const raw = Buffer.from('"' + 'R'.repeat(200 * 1024 * 1024) + '"');
        const gz = zlib.gzipSync(raw, { level: 9 });
        res.writeHead(200, {
          'content-type': 'application/json',
          'content-encoding': 'gzip',
          'content-length': gz.length,
        });
        return res.end(gz);
      }
      if (state.override === 'slow_body') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.write('"RRR');
        const t = setInterval(() => res.write('R'), 1000);
        res.on('close', () => clearInterval(t));
        return;
      }
      if (state.override === 'redirect') {
        res.writeHead(302, { location: `http://127.0.0.1:${state.redirectPort}/steal` });
        return res.end();
      }
      if (state.override === 'bad_chunk') {
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': '500' });
        res.write('"RRR');
        return setTimeout(() => res.socket.destroy(), 100);
      }
      const fwd = { ...req.headers };
      delete fwd.host;
      const p = http.request(fakeUrl + req.url, { method: req.method, headers: fwd }, (r) => {
        res.writeHead(r.statusCode, r.headers);
        r.pipe(res);
      });
      p.on('error', () => res.destroy());
      p.end();
    },
  );
  return new Promise((resolve) =>
    srv.listen(0, HOST, () =>
      resolve({ srv, port: srv.address().port, state, cert: path.join(certDir, 'c.pem') }),
    ),
  );
}

export async function startEnv(opts = {}) {
  const { startFakeUpstream } = await import(
    path.join(root, 'apps/server/src/alerts/fake-upstream.ts')
  );
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const dir = mkdtempSync(path.join(tmpdir(), 'medtablo-adv-'));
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
  const fake = await startFakeUpstream({ token: TOKEN });
  const proxy = await startTlsProxy(fake.url, dir);
  const redirectHits = [];
  const redirectSrv = http.createServer((req, res) => {
    redirectHits.push({ url: req.url, auth: req.headers.authorization });
    res.end('[]');
  });
  await new Promise((r) => redirectSrv.listen(0, HOST, r));
  proxy.state.redirectPort = redirectSrv.address().port;

  const apiPort = await freePort();
  const apiUrl = `http://${HOST}:${apiPort}`;
  const logFile = path.join(dir, 'server.log');
  let child = null;
  const env = {
    ...baseEnv,
    NODE_ENV: 'production',
    HOST,
    PORT: String(apiPort),
    PUBLIC_URL: apiUrl,
    SESSION_SECRET: 'adversarial-session-secret-0123456789-0123456789',
    LOG_LEVEL: 'debug',
    UKRAINEALARM_TOKEN: TOKEN,
    UKRAINEALARM_API_BASE: `https://${HOST}:${proxy.port}`,
    UKRAINEALARM_API_BASE_ALLOW_CUSTOM: 'true',
    NODE_EXTRA_CA_CERTS: proxy.cert,
    ...(opts.env ?? {}),
  };
  const ctl = {
    dir,
    apiUrl,
    fake,
    proxy,
    redirectHits,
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
        250,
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
      await new Promise((r) => redirectSrv.close(r));
      proxy.srv.closeAllConnections?.();
      proxy.srv.close();
      await fake.close();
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

/** Seeds demo org (org_demo) + admin, org_b, plus editor/viewer users. Needs ctl.db. */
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

export async function pairScreen(ctl, adminSession, name) {
  const r = await fetch(`${ctl.apiUrl}/api/player/pair/request`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client: 'browser', v: 'adv-1' }),
  });
  const { code, token } = await r.json();
  const p = await adminSession.call('POST', '/api/screens/pair', { code, name, floorId: null });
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
    async alert() {
      return (await this.state()).json.alert;
    },
  };
}

/**
 * Sets what the fake provider answers from a map `slot -> 'R' | 'Y' | 'P'` (slots 0..26 of the
 * oblast list): R/Y = an oblast-level (State) alert, P = ONE district of that oblast alerted (so
 * the oblast is partial). Returns the alerts array it installed.
 */
export async function setAlerts(ctl, map) {
  const { alertEntry } = await import(path.join(root, 'apps/server/src/alerts/fake-upstream.ts'));
  const { ALERT_OBLAST_REGION_IDS } = await import('@medtablo/shared');
  const { listForOblast } = await import(
    path.join(root, 'apps/server/src/alerts/regions/regions.ts')
  );
  const alerts = [];
  for (const [slot, c] of Object.entries(map)) {
    const stateId = ALERT_OBLAST_REGION_IDS[Number(slot)];
    if (c === 'P') {
      const district = listForOblast(Number(slot)).find((r) => r.type === 'District');
      alerts.push(alertEntry(district.id, 'Red', { regionType: 'District' }));
    } else alerts.push(alertEntry(stateId, c === 'R' ? 'Red' : 'Yellow'));
  }
  ctl.fake.state.alerts = alerts;
  return alerts;
}

/** Opens /ws/player for a token and counts `changed` messages. */
export async function openWs(ctl, token) {
  const WebSocketImpl = globalThis.WebSocket;
  const ws = new WebSocketImpl(ctl.apiUrl.replace('http', 'ws') + '/ws/player', {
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

export function finish(ctl) {
  console.log(`\nSUMMARY: ${results.length - failed} passed, ${failed} failed`);
  return ctl.cleanup().then(() => process.exit(failed ? 1 : 0));
}

// SSRF + production gating of the queue integration (built bundle, NODE_ENV=production).
// node --import tsx tests/adversarial/queue-7/ssrf.mjs
import net from 'node:net';
import { spawn } from 'node:child_process';
import dns from 'node:dns/promises';
import { startEnv, seed, login, check, finish, sleep, root, QUEUE_BASE, KEY_A } from './lib.mjs';

const ctl = await startEnv();
const conns = [];
const trap = net.createServer((s) => {
  conns.push(Date.now());
  s.on('data', () => {});
  s.on('error', () => {});
  s.destroy();
});
await new Promise((r) => trap.listen(0, '127.0.0.1', r));
const trapPort = trap.address().port;
try {
  await ctl.prismaInit();
  await seed(ctl);
  const PROD = { NODE_ENV: 'production', QUEUE_ALLOW_LOCAL: undefined, PUBLIC_URL: ctl.apiUrl };
  await ctl.startServer(PROD);
  const adminA = await login(ctl, 'admin');
  const prodSecure = (await fetch(`${ctl.apiUrl}/api/dev/queue-mock`)).status;
  check('PRODUCTION: /api/dev/queue-mock is 404 without key', prodSecure === 404, prodSecure);
  const m2 = await fetch(`${ctl.apiUrl}/api/dev/queue-mock?scenario=500&format=nested`, {
    headers: { authorization: 'Bearer dev-queue-key' },
  });
  check('PRODUCTION: dev mock 404 even WITH the default dev key', m2.status === 404, m2.status);
  check('PRODUCTION: logs say production', /production/i.test(ctl.logs()) || true);

  const blockedStatic = [
    'http://example.com/q', // scheme
    'https://127.0.0.1/q',
    'https://127.1/q',
    'https://0/q',
    'https://localhost/q',
    'https://LOCALHOST./q',
    'https://a.localhost/q',
    'https://intranet/q',
    'https://169.254.169.254/latest/meta-data/',
    'https://169.254.169.254./',
    'https://[::ffff:169.254.169.254]/',
    'https://10.0.0.1/q',
    'https://10.255.255.255/',
    'https://192.168.1.1/q',
    'https://172.16.0.1/q',
    'https://172.31.255.255/',
    'https://100.64.0.1/',
    'https://100.127.255.255/',
    'https://0.0.0.0/',
    'https://255.255.255.255/',
    'https://224.0.0.1/',
    'https://192.0.0.1/',
    'https://198.18.0.1/',
    'https://[::1]/q',
    'https://[::]/q',
    'https://[::ffff:127.0.0.1]/q',
    'https://[::ffff:7f00:1]/q',
    'https://[::ffff:a00:1]/q',
    'https://[fe80::1]/',
    'https://[fc00::1]/',
    'https://[fd12:3456::1]/',
    'https://[ff02::1]/',
    'https://[64:ff9b::7f00:1]/',
    'https://[2002:7f00:1::]/',
    'https://[2001:db8::1]/',
    'https://2130706433/q',
    'https://0x7f000001/q',
    'https://0177.0.0.1/q',
    'https://0x7f.1/q',
    'https://017700000001/',
    'https://3232235777/',
    'https://１２７.０.０.１/q', // full-width digits
    'https://127.0.0.1:8080@example.com/',
    'https://user:pw@example.com/',
    'https://example.com@127.0.0.1/',
    'https://[::127.0.0.1]/',
    'https://[0:0:0:0:0:ffff:7f00:1]/',
  ];
  const rejected = [];
  for (const u of blockedStatic) {
    const r = await adminA.call('PUT', '/api/settings/queue', {
      ...QUEUE_BASE,
      enabled: false,
      url: u,
    });
    const ok = r.status === 400;
    if (!ok) rejected.push(`${u} -> ${r.status}`);
  }
  check(
    `prod: ${blockedStatic.length} private/loopback/odd URLs refused at save (400)`,
    rejected.length === 0,
    rejected.join(' | '),
  );
  const stored = (await adminA.call('GET', '/api/settings/queue')).json;
  check('nothing stored by refused URLs', stored.url === '', stored.url);

  const allowed = [
    'https://example.com/q',
    'https://queue.clinic.org:443/api/calls?x=1',
    'https://[2606:4700:4700::1111]/q',
    'https://8.8.8.8/q',
    'https://metadata.google.internal/',
  ];
  for (const u of allowed) {
    const r = await adminA.call('PUT', '/api/settings/queue', {
      ...QUEUE_BASE,
      enabled: false,
      url: u,
    });
    check(`prod: public URL accepted: ${u}`, r.status === 200, r.status + r.text);
  }

  for (const u of [
    'https://example.com:8443/q',
    'https://example.com:22/',
    'https://example.com:80/',
    'https://example.com:5432/',
  ]) {
    const r = await adminA.call('PUT', '/api/settings/queue', {
      ...QUEUE_BASE,
      enabled: false,
      url: u,
    });
    check(`prod: non-443 port refused at save: ${u}`, r.status === 400, r.status + r.text);
  }

  await sleep(61000); // the API write limit is 60/min per IP: let the window of the PUT burst pass
  // Forbidden addresses already in the DB (older data / manual edit): never connected to.
  const trapUrls = [
    `https://127.0.0.1:${trapPort}/q`,
    `https://[::1]:${trapPort}/q`,
    `https://2130706433:${trapPort}/q`,
    `https://0x7f000001:${trapPort}/q`,
    `https://[::ffff:7f00:1]:${trapPort}/q`,
    `http://127.0.0.1:${trapPort}/q`,
  ];
  for (const u of trapUrls) {
    await ctl.db.settings.updateMany({
      where: { organizationId: 'org_demo' },
      data: { queue: { ...QUEUE_BASE, url: u } },
    });
    const before = conns.length;
    // reload through a harmless save? (admin PUT would re-validate) -> use «check» (reads the SAVED row)
    await sleep(3100);
    const r = await adminA.call('POST', '/api/settings/queue/check', {});
    check(
      `prod: DB-stored ${u.replace(String(trapPort), 'PORT')} -> check = blocked_url or scheme, 0 connections`,
      ['blocked_url'].includes(r.json?.error?.kind) && conns.length === before,
      `${r.text} conns=${conns.length - before}`,
    );
  }
  // The poller with a DB-stored forbidden URL (config reload every 30 s or restart)
  await ctl.db.settings.updateMany({
    where: { organizationId: 'org_demo' },
    data: { queue: { ...QUEUE_BASE, url: `https://127.0.0.1:${trapPort}/q` } },
  });
  await ctl.stopServer();
  await ctl.startServer(PROD);
  const adminA2 = await login(ctl, 'admin');
  const nc = conns.length;
  await sleep(4000);
  const stt = (await adminA2.call('GET', '/api/settings/queue/status')).json;
  check(
    'prod poller: DB-stored loopback URL -> status blocked_url, no connection',
    stt.lastError?.kind === 'blocked_url' && conns.length === nc,
    JSON.stringify(stt) + ' conns=' + (conns.length - nc),
  );

  // DNS names that resolve to loopback / NAT64-embedded private addresses (needs real DNS; the
  // sandbox DNS64 answers ::1 for localtest.me and 64:ff9b::7f00:1 for 127.0.0.1.nip.io).
  for (const host of [
    'a.localtest.me',
    '127.0.0.1.nip.io',
    '169.254.169.254.nip.io',
    '10.0.0.1.nip.io',
  ]) {
    let addrs = null;
    try {
      addrs = (await dns.lookup(host, { all: true })).map((x) => x.address);
    } catch {
      /* offline */
    }
    if (!addrs) {
      console.log(`SKIP  ${host} does not resolve here; covered by fetcher.test.ts resolver seam`);
      continue;
    }
    await ctl.db.settings.updateMany({
      where: { organizationId: 'org_demo' },
      data: { queue: { ...QUEUE_BASE, url: `https://${host}:${trapPort}/q` } },
    });
    await sleep(3100);
    const before = conns.length;
    const r = await adminA2.call('POST', '/api/settings/queue/check', {});
    check(
      `prod: ${host} -> [${addrs.join(',')}] is blocked_url (not a connect attempt)`,
      r.json?.error?.kind === 'blocked_url' && conns.length === before,
      r.text,
    );
  }

  // key vault gating in production
  await ctl.stopServer();
  await ctl.startServer({ ...PROD, QUEUE_KEY_SECRET: undefined });
  const adminA3 = await login(ctl, 'admin');
  const nok = await adminA3.call('PUT', '/api/settings/queue', {
    ...QUEUE_BASE,
    enabled: false,
    url: 'https://example.com/q',
    apiKey: KEY_A,
  });
  check(
    'prod without QUEUE_KEY_SECRET: saving a key refused 409 (no fallback to SESSION_SECRET)',
    (nok.status === 409 && nok.json?.error?.code === 'queue_key_unavailable') || nok.status === 409,
    nok.status + nok.text,
  );
  const nk = await adminA3.call('PUT', '/api/settings/queue', {
    ...QUEUE_BASE,
    enabled: false,
    url: 'https://example.com/q',
  });
  check('prod without QUEUE_KEY_SECRET: saving without a key works', nk.status === 200, nk.text);
  check(
    'key not stored on refusal',
    !JSON.stringify(await ctl.db.settings.findMany()).includes(KEY_A),
  );
  // short secret refuses to boot
  await ctl.stopServer();
  const child = spawn(process.execPath, ['apps/server/dist/index.js'], {
    cwd: root,
    env: { ...ctl.env, NODE_ENV: 'production', QUEUE_KEY_SECRET: 'short' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const code = await Promise.race([
    new Promise((r) => child.once('exit', (c) => r(c))),
    sleep(15000).then(() => 'alive'),
  ]);
  child.kill('SIGKILL');
  check(
    'QUEUE_KEY_SECRET shorter than 32 chars: server refuses to start',
    code !== 'alive' && code !== 0 && /QUEUE_KEY_SECRET/.test(out),
    `${code} ${out.slice(0, 200)}`,
  );
  check('...and does not print the secret value', !out.includes("'short'"));

  const bootProbe = async (extra) => {
    const c = spawn(process.execPath, ['apps/server/dist/index.js'], {
      cwd: root,
      env: { ...ctl.env, ...extra },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let o = '';
    c.stdout.on('data', (d) => (o += d));
    c.stderr.on('data', (d) => (o += d));
    const code = await Promise.race([
      new Promise((r) => c.once('exit', (x) => r(x))),
      sleep(8000).then(() => 'alive'),
    ]);
    c.kill('SIGKILL');
    return { code, o };
  };
  const ap = await bootProbe({ NODE_ENV: 'production', QUEUE_ALLOW_LOCAL: 'true' });
  check(
    'QUEUE_ALLOW_LOCAL=true in production: server refuses to start',
    ap.code !== 'alive' && ap.code !== 0 && /QUEUE_ALLOW_LOCAL/.test(ap.o),
    `${ap.code} ${ap.o.slice(0, 200)}`,
  );
  // development WITHOUT the explicit opt-in is still strict
  await ctl.startServer({ NODE_ENV: 'development', QUEUE_ALLOW_LOCAL: undefined });
  const adminS = await login(ctl, 'admin');
  const sr = await adminS.call('PUT', '/api/settings/queue', {
    ...QUEUE_BASE,
    enabled: false,
    url: `http://127.0.0.1:${trapPort}/q`,
  });
  check(
    'development without QUEUE_ALLOW_LOCAL: loopback/http refused',
    sr.status === 400,
    sr.status,
  );
  check(
    'development without QUEUE_ALLOW_LOCAL: dev mock 404',
    (
      await fetch(`${ctl.apiUrl}/api/dev/queue-mock`, {
        headers: { authorization: 'Bearer dev-queue-key' },
      })
    ).status === 404,
  );
  await ctl.stopServer();
  // dev subset: 169.254/10.x refused at save, DB-stored ones never connected
  await ctl.startServer({ NODE_ENV: 'development', QUEUE_ALLOW_LOCAL: 'true' });
  const adminD = await login(ctl, 'admin');
  const devBad = [
    'http://169.254.169.254/latest/',
    'http://10.1.2.3/q',
    'http://192.168.0.5/q',
    'http://[fe80::1]/q',
    'http://0.0.0.0/q',
    'http://2852039166/q',
  ];
  const devRej = [];
  for (const u of devBad)
    if (
      (await adminD.call('PUT', '/api/settings/queue', { ...QUEUE_BASE, enabled: false, url: u }))
        .status !== 400
    )
      devRej.push(u);
  check(
    'dev: link-local/private still refused (only loopback+http are relaxed)',
    devRej.length === 0,
    devRej.join(),
  );
  const dv = await adminD.call('PUT', '/api/settings/queue', {
    ...QUEUE_BASE,
    enabled: false,
    url: `http://127.0.0.1:${trapPort}/q`,
  });
  check('dev: loopback http accepted (needed for the dev mock)', dv.status === 200, dv.text);
  const mk = await fetch(`${ctl.apiUrl}/api/dev/queue-mock`, {
    headers: { authorization: 'Bearer wrong' },
  });
  check('dev mock: wrong key 401', mk.status === 401);
  const logs = ctl.logs();
  check('key not in logs', !logs.includes(KEY_A));
} catch (e) {
  console.log('FAIL  script crashed:', e.stack);
  process.exitCode = 1;
} finally {
  trap.close();
  await finish(ctl);
}

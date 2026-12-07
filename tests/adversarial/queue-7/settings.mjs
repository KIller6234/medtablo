// 7.1 settings API: roles, CSRF/Origin, strict schema, key handling, «Перевірити зараз».
// node --import tsx tests/adversarial/queue-7/settings.mjs
import { startEnv, seed, login, check, finish, sleep, QUEUE_BASE, KEY_A } from './lib.mjs';

const ctl = await startEnv();
const seen = [];
const hasSecret = (o) => {
  const t = typeof o === 'string' ? o : JSON.stringify(o);
  return t.includes(KEY_A) || /keyEnc|"apiKey"|v\d\.[A-Za-z0-9_-]{8,}\./.test(t);
};
try {
  await ctl.prismaInit();
  await seed(ctl);
  await ctl.startServer();
  const f = ctl.fake;
  const adminA = await login(ctl, 'admin');
  const editorA = await login(ctl, 'editor_a');
  const viewerA = await login(ctl, 'viewer_a');
  const adminB = await login(ctl, 'admin_b');
  const rec = (r) => (seen.push(r.text), r);
  const good = { ...QUEUE_BASE, url: `${f.base}/q?tenant=SECRETQUERY`, apiKey: KEY_A };
  f.routes['/q'] = { mode: 'json', body: [{ ticket: 'A1', cabinet: '1', extra: 'zz' }] };

  // roles
  const anon = async (method, p, body, origin = ctl.apiUrl) =>
    (
      await fetch(`${ctl.apiUrl}${p}`, {
        method,
        headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      })
    ).status;
  for (const [m, p] of [
    ['GET', '/api/settings/queue'],
    ['PUT', '/api/settings/queue'],
    ['GET', '/api/settings/queue/status'],
    ['POST', '/api/settings/queue/check'],
  ]) {
    check(`anonymous ${m} ${p} 401`, (await anon(m, p, m === 'GET' ? undefined : good)) === 401);
  }
  check(
    'anonymous PUT no Origin 401',
    (await anon('PUT', '/api/settings/queue', good, null)) === 401,
  );
  for (const [n, s] of [
    ['viewer', viewerA],
    ['editor', editorA],
  ]) {
    check(`${n} GET 200`, rec(await s.call('GET', '/api/settings/queue')).status === 200);
    check(`${n} status 200`, rec(await s.call('GET', '/api/settings/queue/status')).status === 200);
    const p = rec(await s.call('PUT', '/api/settings/queue', good));
    check(`${n} PUT 403`, p.status === 403, p.status + p.text);
    check(
      `${n} PUT garbage 403 (before validation)`,
      rec(await s.call('PUT', '/api/settings/queue', { x: 1 })).status === 403,
    );
    check(
      `${n} POST check 403`,
      rec(await s.call('POST', '/api/settings/queue/check', {})).status === 403,
    );
  }
  // CSRF
  const noOrigin = rec(await adminA.call('PUT', '/api/settings/queue', good, { origin: null }));
  check(
    'admin PUT without Origin rejected',
    noOrigin.status >= 400 && noOrigin.status < 500,
    noOrigin.status,
  );
  const evil = rec(
    await adminA.call('PUT', '/api/settings/queue', good, { origin: 'https://evil.example' }),
  );
  check(
    'admin PUT with foreign Origin rejected',
    evil.status === 403 || evil.status === 401,
    evil.status,
  );
  const evilCheck = rec(
    await adminA.call('POST', '/api/settings/queue/check', {}, { origin: 'https://evil.example' }),
  );
  check(
    'admin POST check foreign Origin rejected',
    evilCheck.status === 403 || evilCheck.status === 401,
    evilCheck.status,
  );
  check(
    'nothing saved by rejected requests',
    (await adminA.call('GET', '/api/settings/queue')).json.url === '',
  );

  // strict schema
  const bad = async (name, body, expectStatus = 400) => {
    const r = rec(await adminA.call('PUT', '/api/settings/queue', body));
    check(`reject: ${name}`, r.status === expectStatus, `${r.status} ${r.text.slice(0, 160)}`);
  };
  await bad('unknown field', { ...good, foo: 1 });
  await bad('forged keyEnc', { ...good, keyEnc: 'v1.a.b.c' });
  await bad('interval 4', { ...good, intervalSec: 4 });
  await bad('interval 31', { ...good, intervalSec: 31 });
  await bad('interval 5.5', { ...good, intervalSec: 5.5 });
  await bad('interval "10"', { ...good, intervalSec: '10' });
  await bad('interval NaN-ish null', { ...good, intervalSec: null });
  await bad('listField __proto__', { ...good, listField: '__proto__' });
  await bad('ticketField constructor.x', { ...good, ticketField: 'a.constructor' });
  await bad('cabinetField prototype', { ...good, cabinetField: 'prototype' });
  await bad('path a..b', { ...good, listField: 'a..b' });
  await bad('path depth 7', { ...good, listField: 'a.b.c.d.e.f.g' });
  await bad('path with space', { ...good, ticketField: 'a b' });
  await bad('empty ticketField', { ...good, ticketField: '' });
  await bad('ftp url', { ...good, url: 'ftp://example.com/x' });
  await bad('javascript url', { ...good, url: 'javascript:alert(1)' });
  await bad('userinfo url', { ...good, url: 'http://user:pw@example.com/' });
  await bad('2049-char url', { ...good, url: 'http://example.com/' + 'a'.repeat(2040) });
  await bad('short key', { ...good, apiKey: 'short' });
  await bad('key with space', { ...good, apiKey: 'abcd efgh1234' });
  await bad('key with newline (header injection)', { ...good, apiKey: 'abcdefgh\r\nX-Evil: 1' });
  await bad('key 513 chars', { ...good, apiKey: 'a'.repeat(513) });
  await bad('apiKey + clearKey', { ...good, clearKey: true });
  await bad('enabled without url', { ...QUEUE_BASE, url: '' });
  await bad('array body', [good]);
  const nonJson = rec(await adminA.call('PUT', '/api/settings/queue', '{not json', { raw: true }));
  check('malformed JSON 400', nonJson.status === 400, nonJson.status);
  check(
    'rejected requests saved nothing',
    (await adminA.call('GET', '/api/settings/queue')).json.url === '',
  );

  // happy path + secrecy
  const put = rec(await adminA.call('PUT', '/api/settings/queue', good));
  check('admin PUT 200 keySet', put.status === 200 && put.json.keySet === true, put.text);
  check('PUT response has no key / keyEnc', !hasSecret(put.text));
  const g = rec(await adminA.call('GET', '/api/settings/queue'));
  check(
    'GET admin: full URL, keySet, no secret, no-store',
    g.json.url.includes('SECRETQUERY') &&
      g.json.keySet &&
      !hasSecret(g.text) &&
      /no-store/.test(g.headers.get('cache-control') ?? ''),
  );
  const gv = rec(await viewerA.call('GET', '/api/settings/queue'));
  check(
    'GET viewer: query string hidden',
    !gv.text.includes('SECRETQUERY') && gv.json.url === f.base,
    gv.text,
  );
  check('GET viewer: no secret', !hasSecret(gv.text));
  await sleep(1500);
  const stt = rec(await viewerA.call('GET', '/api/settings/queue/status'));
  check(
    'status ok + no secret/URL',
    stt.json.status === 'ok' && !hasSecret(stt.text) && !stt.text.includes('SECRETQUERY'),
    stt.text,
  );
  check(
    'upstream got the key as Bearer (and only that way)',
    f.hits.length > 0 && f.hits.every((h) => h.auth === `Bearer ${KEY_A}`),
  );
  check(
    'org B does not see org A settings',
    (await adminB.call('GET', '/api/settings/queue')).json.url === '' &&
      !rec(await adminB.call('GET', '/api/settings/queue')).text.includes('SECRETQUERY'),
  );
  check(
    'org B status is off',
    (await adminB.call('GET', '/api/settings/queue/status')).json.status === 'off',
  );

  // keep key when omitted; clear; origin change drops key
  const keep = rec(
    await adminA.call('PUT', '/api/settings/queue', { ...QUEUE_BASE, url: `${f.base}/q2` }),
  );
  check('same origin, other path, no apiKey: key kept', keep.json.keySet === true, keep.text);
  const moved = rec(
    await adminA.call('PUT', '/api/settings/queue', {
      ...QUEUE_BASE,
      url: `http://localhost:${f.port}/q`,
    }),
  );
  check(
    'other origin (localhost vs 127.0.0.1) without new key: key dropped',
    moved.status === 200 && moved.json.keySet === false,
    moved.text,
  );
  const before = f.hits.length;
  await sleep(2500);
  const fresh = f.hits.slice(before);
  check(
    'after the move the upstream sees NO Authorization header',
    fresh.length > 0 && fresh.every((h) => h.auth === null),
    JSON.stringify(fresh.map((h) => h.auth)),
  );
  const back = rec(
    await adminA.call('PUT', '/api/settings/queue', {
      ...good,
      url: `http://localhost:${f.port}/q`,
      apiKey: KEY_A,
    }),
  );
  check('other origin WITH new key keeps the new key', back.json.keySet === true);
  const clr = rec(
    await adminA.call('PUT', '/api/settings/queue', {
      ...QUEUE_BASE,
      url: `http://localhost:${f.port}/q`,
      clearKey: true,
    }),
  );
  check('clearKey removes the key', clr.json.keySet === false);
  const clr2 = rec(
    await adminA.call('PUT', '/api/settings/queue', { ...QUEUE_BASE, enabled: false, url: '' }),
  );
  check('empty url + disabled accepted', clr2.status === 200 && clr2.json.url === '');

  // check ("Перевірити зараз")
  await adminA.call('PUT', '/api/settings/queue', { ...good, url: `${f.base}/q` });
  f.routes['/q'] = {
    mode: 'json',
    body: { data: { calls: [{ ticket: 'T1', cabinet: '5', secretField: 1 }] } },
  };
  const stateBefore = JSON.stringify(
    (await adminA.call('GET', '/api/settings/queue/status')).json.callsCount,
  );
  await adminA.call('PUT', '/api/settings/queue', {
    ...QUEUE_BASE,
    url: `${f.base}/q`,
    listField: 'data.calls',
  });
  const evilHits0 = f.hits.length;
  const c1 = rec(
    await adminA.call('POST', '/api/settings/queue/check', {
      url: `${f.base}/EVIL`,
      listField: 'x',
    }),
  );
  check(
    'check 200 with calls + fieldsSeen',
    c1.status === 200 &&
      c1.json.ok === true &&
      c1.json.calls.length === 1 &&
      c1.json.fieldsSeen.includes('secretField'),
    c1.text,
  );
  check(
    'check ignores a body (SAVED settings only)',
    !f.hits.slice(evilHits0).some((h) => h.path === '/EVIL'),
  );
  check('check answer has no secret', !hasSecret(c1.text));
  const c2 = rec(await adminA.call('POST', '/api/settings/queue/check', {}));
  check(
    'second check within 3 s: 429 + Retry-After',
    c2.status === 429 && Number(c2.headers.get('retry-after')) >= 1,
    c2.status,
  );
  const cB = rec(await adminB.call('POST', '/api/settings/queue/check', {}));
  check(
    'org B is not limited by org A (own bucket: 200 not 429)',
    cB.status === 200 && cB.json.error?.kind === 'not_configured',
    cB.status + cB.text,
  );
  await sleep(3200);
  f.routes['/q'] = { mode: 'status', status: 500, text: '{"e":"UPSTREAM-SECRET-TEXT"}' };
  const c3 = rec(await adminA.call('POST', '/api/settings/queue/check', {}));
  check(
    'check on 500: ok=false, kind http_error, upstream text not echoed',
    c3.json.ok === false &&
      c3.json.error.kind === 'http_error' &&
      !c3.text.includes('UPSTREAM-SECRET'),
    c3.text,
  );
  await sleep(3200);
  f.routes['/q'] = { mode: 'json', body: { nope: 1 } };
  const c4 = rec(await adminA.call('POST', '/api/settings/queue/check', {}));
  check('check wrong shape -> bad_shape', c4.json.error?.kind === 'bad_shape', c4.text);
  void stateBefore;

  // forged ciphertext from another org must not open (AAD binding)
  const rowA = await ctl.db.settings.findFirst({ where: { organizationId: 'org_demo' } });
  await adminA.call('PUT', '/api/settings/queue', { ...good, url: `${f.base}/q` });
  const rowA2 = await ctl.db.settings.findFirst({ where: { organizationId: 'org_demo' } });
  void rowA;
  const stolen = rowA2.queue.keyEnc;
  const setB = (queue) =>
    ctl.db.settings.upsert({
      where: { organizationId: 'org_b' },
      update: { queue },
      create: {
        organizationId: 'org_b',
        langRotation: { langs: ['uk'], seconds: 15 },
        alerts: {},
        queue,
      },
    });
  await setB({ ...QUEUE_BASE, url: `${f.base}/b`, keyEnc: stolen });
  await adminB.call('GET', '/api/settings/queue'); // touch
  await ctl.stopServer();
  const hb = f.hits.length;
  await ctl.startServer();
  await sleep(3000);
  const stB = rec(await adminB.call('GET', '/api/settings/queue/status'));
  check(
    'copied ciphertext does not open in another org: key_unreadable, no request made with it',
    stB.json.lastError?.kind === 'key_unreadable' && !f.hits.slice(hb).some((h) => h.path === '/b'),
    stB.text,
  );
  check(
    'server still healthy after bad ciphertext',
    (await fetch(`${ctl.apiUrl}/api/health`)).status === 200,
  );
  // garbage Settings.queue JSON
  await setB({ enabled: 'yes', url: 12, intervalSec: 'x', keyEnc: 5, listField: '__proto__' });
  const gb = rec(await adminB.call('GET', '/api/settings/queue'));
  check(
    'garbage stored settings -> defaults, 200',
    gb.status === 200 && gb.json.enabled === false,
    gb.text,
  );

  // dev mock gating (dev server: reachable with key only)
  const m0 = await fetch(`${ctl.apiUrl}/api/dev/queue-mock`);
  const m1 = await fetch(`${ctl.apiUrl}/api/dev/queue-mock`, {
    headers: { authorization: 'Bearer dev-queue-key' },
  });
  check('dev mock: 401 without key, 200 with (dev server)', m0.status === 401 && m1.status === 200);

  // global secrecy
  const dump = JSON.stringify({
    s: await ctl.db.settings.findMany(),
    a: await ctl.db.auditLog.findMany(),
  });
  check('key absent from DB dump and logs', !dump.includes(KEY_A) && !ctl.logs().includes(KEY_A));
  check('no response in the whole run contained the key', !seen.some((t) => t.includes(KEY_A)));
  check('audit does not contain SECRETQUERY or key', !dump.includes('SECRETQUERY'));
  const au = await ctl.db.auditLog.findMany({ where: { entity: 'queue-settings' } });
  console.log('INFO audit details sample:', JSON.stringify(au.slice(0, 3).map((a) => a.details)));
} catch (e) {
  console.log('FAIL  script crashed:', e.stack);
  process.exitCode = 1;
} finally {
  await finish(ctl);
}

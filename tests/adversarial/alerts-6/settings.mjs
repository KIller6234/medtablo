// 6.2 settings API adversarial run. node --import tsx tests/adversarial/alerts-6/settings.mjs
import { startEnv, seed, login, check, finish, TOKEN } from './lib.mjs';

const ctl = await startEnv();
const seen = []; // every response text, grepped for the token at the end
try {
  await ctl.prismaInit();
  await seed(ctl);
  await ctl.startServer();
  const adminA = await login(ctl, 'admin');
  const editorA = await login(ctl, 'editor_a');
  const viewerA = await login(ctl, 'viewer_a');
  const adminB = await login(ctl, 'admin_b');
  const rec = (r) => (seen.push(r.text), r);
  const good = { oblast: 21, hromadaUid: '', partialAsYellow: true, siren: true };
  const anon = async (method, body, origin = ctl.apiUrl) => {
    const r = await fetch(`${ctl.apiUrl}/api/settings/alerts`, {
      method,
      headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return r.status;
  };

  // --- roles
  check('GET anonymous 401', (await anon('GET')) === 401);
  check('PUT anonymous 401', (await anon('PUT', good)) === 401);
  check('PUT anonymous without Origin 401', (await anon('PUT', good, null)) === 401);
  for (const [n, s] of [
    ['viewer', viewerA],
    ['editor', editorA],
  ]) {
    const g = rec(await s.call('GET', '/api/settings/alerts'));
    check(
      `GET as ${n} 200 + no-store`,
      g.status === 200 && /no-store/.test(g.headers.get('cache-control') ?? ''),
      g.status,
    );
    const p = rec(await s.call('PUT', '/api/settings/alerts', good));
    check(`PUT as ${n} 403`, p.status === 403, p.status + p.text);
    const p2 = rec(await s.call('PUT', '/api/settings/alerts', { garbage: 1 }));
    check(`PUT garbage as ${n}: 403 before validation`, p2.status === 403, p2.status);
    const st = rec(await s.call('GET', '/api/settings/alerts/status'));
    check(`status as ${n} 200`, st.status === 200, st.status);
  }
  check(
    'status anonymous 401',
    (await fetch(`${ctl.apiUrl}/api/settings/alerts/status`)).status === 401,
  );

  // --- CSRF
  const evil = await adminA.call('PUT', '/api/settings/alerts', good, {
    origin: 'https://evil.example',
  });
  check('PUT with foreign Origin 403', evil.status === 403, evil.status);
  const noOrigin = await adminA.call('PUT', '/api/settings/alerts', good, { origin: null });
  check('PUT with session cookie and no Origin 403', noOrigin.status === 403, noOrigin.status);
  const nullOrigin = await adminA.call('PUT', '/api/settings/alerts', good, { origin: 'null' });
  check('PUT with Origin: null 403', nullOrigin.status === 403, nullOrigin.status);
  const dbBefore = await ctl.db.settings.findUnique({ where: { organizationId: 'org_demo' } });
  check(
    'rejected PUTs did not write (oblast still 10)',
    dbBefore.alerts.oblast === 10,
    JSON.stringify(dbBefore.alerts),
  );

  // --- strict schema
  const bad = [
    ['extra key', { ...good, foo: 1 }],
    ['uidChanges forge', { ...good, uidChanges: [] }],
    ['uidChanges forge (numbers)', { ...good, uidChanges: [1, 2, 3] }],
    ['organizationId smuggled', { ...good, organizationId: 'org_b' }],
    ['oblast 27', { ...good, oblast: 27 }],
    ['oblast -1', { ...good, oblast: -1 }],
    ['oblast "5"', { ...good, oblast: '5' }],
    ['oblast 1.5', { ...good, oblast: 1.5 }],
    ['oblast NaN-ish null string', { ...good, oblast: 'null' }],
    ['oblast missing', { hromadaUid: '', partialAsYellow: true, siren: true }],
    ['uid "0"', { ...good, hromadaUid: '0' }],
    ['uid "000"', { ...good, hromadaUid: '000' }],
    ['uid "abc"', { ...good, hromadaUid: 'abc' }],
    ['uid 9 digits', { ...good, hromadaUid: '123456789' }],
    ['uid with space', { ...good, hromadaUid: ' 12' }],
    ['uid path traversal', { ...good, hromadaUid: '../1' }],
    ['uid "1e3"', { ...good, hromadaUid: '1e3' }],
    ['uid fullwidth digits', { ...good, hromadaUid: '１２３' }],
    ['uid arabic-indic digits', { ...good, hromadaUid: '١٢٣' }],
    ['uid number', { ...good, hromadaUid: 123 }],
    ['uid with newline', { ...good, hromadaUid: '12\n' }],
    ['uid undefined (missing)', { oblast: 1, partialAsYellow: true, siren: true }],
    ['bool as string', { ...good, siren: 'true' }],
    ['bool as 1', { ...good, partialAsYellow: 1 }],
    ['showMap as string', { ...good, showMap: 'false' }],
    ['showMap null', { ...good, showMap: null }],
    ['empty object', {}],
    ['array body', [good]],
    ['null body', null],
  ];
  for (const [n, b] of bad) {
    const r = rec(await adminA.call('PUT', '/api/settings/alerts', b));
    check(`reject ${n}`, r.status === 400, `${r.status} ${r.text.slice(0, 120)}`);
  }
  const inv = await adminA.call('PUT', '/api/settings/alerts', '{not json', { raw: true });
  check('reject invalid JSON 400', inv.status === 400, inv.status);
  const big = await adminA.call(
    'PUT',
    '/api/settings/alerts',
    JSON.stringify({ ...good, x: 'a'.repeat(2_000_000) }),
    { raw: true },
  );
  check('reject 2 MB body (413/400)', big.status === 413 || big.status === 400, big.status);
  const afterBad = await ctl.db.settings.findUnique({ where: { organizationId: 'org_demo' } });
  check(
    'rejected bodies wrote nothing',
    afterBad.alerts.oblast === 10 && !('foo' in afterBad.alerts) && !afterBad.alerts.uidChanges,
    JSON.stringify(afterBad.alerts),
  );

  // --- valid writes, normalisation, audit, no-op
  const ok1 = rec(
    await adminA.call('PUT', '/api/settings/alerts', { ...good, oblast: 21, hromadaUid: '' }),
  );
  check(
    'admin PUT 200 + no-store',
    ok1.status === 200 && /no-store/.test(ok1.headers.get('cache-control') ?? ''),
    ok1.status + ok1.text,
  );
  check(
    'PUT response has exactly the 4 fields',
    ok1.json &&
      Object.keys(ok1.json).sort().join() === 'hromadaUid,oblast,partialAsYellow,showMap,siren',
    ok1.text,
  );
  const ok2 = rec(
    await adminA.call('PUT', '/api/settings/alerts', { ...good, hromadaUid: '00123' }),
  );
  check(
    'uid "00123" canonicalised to "123"',
    ok2.status === 200 && ok2.json.hromadaUid === '123',
    ok2.text,
  );
  const g2 = rec(await viewerA.call('GET', '/api/settings/alerts'));
  check(
    'GET shows canonical uid and no uidChanges',
    g2.json.hromadaUid === '123' && !('uidChanges' in g2.json),
    g2.text,
  );
  const ok3 = rec(await adminA.call('PUT', '/api/settings/alerts', { ...good, hromadaUid: '123' }));
  check('same uid different spelling is a no-op', ok3.status === 200, ok3.text);
  rec(await adminA.call('PUT', '/api/settings/alerts', { ...good, hromadaUid: '0000123' }));
  const stored = await ctl.db.settings.findUnique({ where: { organizationId: 'org_demo' } });
  check(
    'uid changes counted once for 00123/123/0000123',
    stored.alerts.uidChanges.length === 1,
    JSON.stringify(stored.alerts.uidChanges),
  );
  const audits = await ctl.db.auditLog.findMany({
    where: { organizationId: 'org_demo', entity: 'alerts-settings' },
    orderBy: { createdAt: 'asc' },
  });
  check(
    'audit: 2 rows (oblast change, uid change), none for no-ops',
    audits.length === 2,
    JSON.stringify(audits.map((a) => a.details)),
  );
  check(
    'audit actor is the admin login',
    audits.every((a) => a.actor === 'admin' && a.userId),
    JSON.stringify(audits.map((a) => a.actor)),
  );
  check(
    'audit details are from/to only',
    JSON.stringify(audits[0].details).includes('"from":10') &&
      !JSON.stringify(audits).includes('uidChanges'),
    JSON.stringify(audits[0].details),
  );
  const stat = rec(await viewerA.call('GET', '/api/settings/alerts/status'));
  const keys = Object.keys(stat.json).sort().join();
  check(
    'status shape',
    keys ===
      'consecutiveErrors,hasData,hromadaFresh,lastError,lastSuccessAt,level,map,nextAttemptAt,oblast,source,status',
    keys,
  );
  check('status no-store', /no-store/.test(stat.headers.get('cache-control') ?? ''));
  const statB = rec(await adminB.call('GET', '/api/settings/alerts/status'));
  check(
    'org without region: status idle, no errors/times',
    statB.json.status === 'idle' &&
      statB.json.lastError === null &&
      statB.json.lastSuccessAt === null,
    statB.text,
  );

  // --- tenant isolation: B's admin never sees/changes A's settings
  const gB = rec(await adminB.call('GET', '/api/settings/alerts'));
  check(
    'org B settings are its own defaults',
    gB.json.oblast === null && gB.json.hromadaUid === null,
    gB.text,
  );
  const wB = rec(
    await adminB.call('PUT', '/api/settings/alerts', {
      oblast: 3,
      hromadaUid: '',
      partialAsYellow: false,
      siren: false,
    }),
  );
  const aAfter = await adminA.call('GET', '/api/settings/alerts');
  check(
    'B write does not touch A',
    wB.status === 200 && aAfter.json.oblast === 21 && aAfter.json.hromadaUid === '123',
    aAfter.text,
  );

  // --- 3 uid changes per 24 h (org B)
  const seq = [];
  for (const u of ['10', '11', '12', '13'])
    seq.push(
      (
        await adminB.call('PUT', '/api/settings/alerts', {
          oblast: 3,
          hromadaUid: u,
          partialAsYellow: false,
          siren: false,
        })
      ).status,
    );
  check('B: 3 uid changes OK, the 4th is 429', seq.join() === '200,200,200,429', seq.join());
  const r429 = rec(
    await adminB.call('PUT', '/api/settings/alerts', {
      oblast: 3,
      hromadaUid: '13',
      partialAsYellow: false,
      siren: false,
    }),
  );
  check(
    '429 body is code hromada_rate_limit',
    r429.status === 429 && /hromada_rate_limit/.test(r429.text),
    r429.text,
  );
  const clr = await adminB.call('PUT', '/api/settings/alerts', {
    oblast: 3,
    hromadaUid: '',
    partialAsYellow: false,
    siren: false,
  });
  check('clearing the uid is allowed at the limit', clr.status === 200, clr.status + clr.text);
  const again = await adminB.call('PUT', '/api/settings/alerts', {
    oblast: 3,
    hromadaUid: '12',
    partialAsYellow: false,
    siren: false,
  });
  check('re-adding an earlier uid still counts (429)', again.status === 429, again.status);
  const sirenOnly = await adminB.call('PUT', '/api/settings/alerts', {
    oblast: 3,
    hromadaUid: '',
    partialAsYellow: true,
    siren: true,
  });
  check('other fields can change at the limit', sirenOnly.status === 200, sirenOnly.status);
  const bRow = await ctl.db.settings.findUnique({ where: { organizationId: 'org_b' } });
  check(
    'uidChanges bookkeeping has 3 entries in DB',
    bRow.alerts.uidChanges.length === 3,
    JSON.stringify(bRow.alerts),
  );
  // history older than 24 h expires
  await ctl.db.settings.update({
    where: { organizationId: 'org_b' },
    data: {
      alerts: { ...bRow.alerts, uidChanges: bRow.alerts.uidChanges.map((t) => t - 25 * 3600_000) },
    },
  });
  const afterExpiry = await adminB.call('PUT', '/api/settings/alerts', {
    oblast: 3,
    hromadaUid: '14',
    partialAsYellow: true,
    siren: true,
  });
  check(
    'changes older than 24 h no longer count',
    afterExpiry.status === 200,
    afterExpiry.status + afterExpiry.text,
  );
  // forged history in DB with garbage types must not crash
  await ctl.db.settings.update({
    where: { organizationId: 'org_b' },
    data: {
      alerts: { oblast: 3, hromadaUid: '14', partialAsYellow: true, siren: true, uidChanges: 'x' },
    },
  });
  const garbageHist = await adminB.call('PUT', '/api/settings/alerts', {
    oblast: 3,
    hromadaUid: '15',
    partialAsYellow: true,
    siren: true,
  });
  check(
    'garbage uidChanges in DB tolerated',
    garbageHist.status === 200,
    garbageHist.status + garbageHist.text,
  );

  // --- parallel race at the per-org rate limit (fresh org C)
  await ctl.db.organization.create({ data: { id: 'org_c', name: 'C' } });
  const argon2 = (await import('../../../node_modules/argon2/argon2.cjs')).default;
  const { PASS } = await import('./lib.mjs');
  await ctl.db.user.create({
    data: {
      login: 'admin_c',
      organizationId: 'org_c',
      role: 'admin',
      name: 'c',
      passwordHash: await argon2.hash(PASS, { type: argon2.argon2id }),
    },
  });
  const adminC = await login(ctl, 'admin_c');
  const par = await Promise.all(
    ['21', '22', '23', '24', '25', '26', '27', '28', '29', '30'].map((u) =>
      adminC
        .call('PUT', '/api/settings/alerts', {
          oblast: 5,
          hromadaUid: u,
          partialAsYellow: true,
          siren: true,
        })
        .then((r) => r.status),
    ),
  );
  const n200 = par.filter((s) => s === 200).length,
    n429 = par.filter((s) => s === 429).length;
  check('10 parallel uid changes: exactly 3 win, 7 are 429', n200 === 3 && n429 === 7, par.join());
  const cRow = await ctl.db.settings.findUnique({ where: { organizationId: 'org_c' } });
  check(
    'bookkeeping has exactly 3 entries after the race',
    cRow.alerts.uidChanges.length === 3,
    JSON.stringify(cRow.alerts.uidChanges),
  );

  // --- the 30-uid cap and a race on the last slot
  // Free A and B and C of uids, then 29 other orgs use 29 distinct uids.
  const reset = (id) =>
    ctl.db.settings.updateMany({
      where: { organizationId: id },
      data: { alerts: { oblast: 5, hromadaUid: '', partialAsYellow: true, siren: true } },
    });
  for (const id of ['org_demo', 'org_b', 'org_c']) await reset(id);
  for (let i = 0; i < 29; i++) {
    const id = `org_fill_${i}`;
    await ctl.db.organization.create({ data: { id, name: id } });
    await ctl.db.settings.create({
      data: {
        organizationId: id,
        langRotation: { langs: ['uk'], seconds: 15 },
        alerts: { oblast: 5, hromadaUid: String(1000 + i), partialAsYellow: true, siren: true },
        queue: {},
      },
    });
  }
  const adminA2 = await login(ctl, 'admin'); // sessions survive, but a fresh one is cheap
  void adminA2;
  const race = await Promise.all([
    adminA.call('PUT', '/api/settings/alerts', {
      oblast: 5,
      hromadaUid: '5001',
      partialAsYellow: true,
      siren: true,
    }),
    adminB.call('PUT', '/api/settings/alerts', {
      oblast: 5,
      hromadaUid: '5002',
      partialAsYellow: true,
      siren: true,
    }),
    adminC.call('PUT', '/api/settings/alerts', {
      oblast: 5,
      hromadaUid: '5003',
      partialAsYellow: true,
      siren: true,
    }),
  ]);
  const st = race
    .map((r) => r.status)
    .sort()
    .join();
  check(
    'race at 29/30 slots: exactly one 200, two 409',
    st === '200,409,409',
    st + ' ' + race.map((r) => r.text).join('|'),
  );
  check(
    '409 is hromada_limit',
    race.filter((r) => r.status === 409).every((r) => /hromada_limit/.test(r.text)),
  );
  const sharedUid = await adminA.call('PUT', '/api/settings/alerts', {
    oblast: 5,
    hromadaUid: '1000',
    partialAsYellow: true,
    siren: true,
  });
  const sharedB = await adminB.call('PUT', '/api/settings/alerts', {
    oblast: 5,
    hromadaUid: '1000',
    partialAsYellow: true,
    siren: true,
  });
  check(
    'an already-polled uid never needs a slot (shared)',
    sharedB.status === 200 || sharedB.status === 429,
    sharedUid.status + '/' + sharedB.status,
  );
  const noUid = await adminC.call('PUT', '/api/settings/alerts', {
    oblast: 5,
    hromadaUid: '',
    partialAsYellow: false,
    siren: true,
  });
  check('at the cap, uid-less saves still work', noUid.status === 200, noUid.status + noUid.text);
  const nullRegion = await adminC.call('PUT', '/api/settings/alerts', {
    oblast: null,
    hromadaUid: '9999',
    partialAsYellow: false,
    siren: true,
  });
  check(
    'uid with no oblast needs no slot (not polled)',
    nullRegion.status === 200 || nullRegion.status === 429,
    nullRegion.status + nullRegion.text,
  );

  // --- secrets
  for (const s of [adminA, adminB]) {
    rec(await s.call('GET', '/api/settings/alerts'));
    rec(await s.call('GET', '/api/settings/alerts/status'));
  }
  const audRows = JSON.stringify(await ctl.db.auditLog.findMany());
  check('token not in any API response', !seen.some((t) => t.includes(TOKEN)));
  check('token not in audit rows', !audRows.includes(TOKEN));
  check('token not in server log (level debug)', !ctl.logs().includes(TOKEN), 'FOUND');
  check('token not in Authorization-ish log lines', !/Bearer SECRET/.test(ctl.logs()));
  check(
    'no uidChanges in any 2xx response',
    !seen.filter((t) => !/"error"/.test(t)).some((t) => t.includes('uidChanges')),
  );
} catch (e) {
  console.log('SCENARIO ERROR', e);
  check('scenario completed', false, String(e));
}
await finish(ctl);

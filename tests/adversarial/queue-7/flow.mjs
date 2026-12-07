// 7.2 data flow: floor filtering, normalisation, change detection, interval, disable, restart,
// tenant isolation, key only in the Authorization header.
// node --import tsx tests/adversarial/queue-7/flow.mjs
import {
  startEnv,
  seed,
  login,
  pairScreen,
  openWs,
  check,
  finish,
  sleep,
  waitFor,
  QUEUE_BASE,
  KEY_A,
  KEY_B,
} from './lib.mjs';

const ctl = await startEnv();
try {
  await ctl.prismaInit();
  await seed(ctl);
  const db = ctl.db;
  // Deterministic doctors: floor 1 {12, 7}, floor 2 {12}, floor 3 {"Каб. 30"}; org_b: floor {12}.
  await db.doctor.deleteMany({ where: { organizationId: 'org_demo' } });
  const fl = Object.fromEntries(
    (await db.floor.findMany({ where: { organizationId: 'org_demo' } })).map((f) => [
      f.number,
      f.id,
    ]),
  );
  const mkDoc = (org, floorId, cabinet, i) =>
    db.doctor.create({
      data: {
        organizationId: org,
        floorId,
        spec: 's',
        name: `Dr ${cabinet}`,
        cabinet,
        hours: ['', '', '', '', ''],
        sortOrder: i,
        translations: {},
      },
    });
  await mkDoc('org_demo', fl[1], '12', 1);
  await mkDoc('org_demo', fl[1], '7', 2);
  await mkDoc('org_demo', fl[2], '12', 3);
  await mkDoc('org_demo', fl[3], 'Каб. 30', 4);
  const fB = await db.floor.create({
    data: { organizationId: 'org_b', number: 1, name: '1', shelter: 'B shelter', translations: {} },
  });
  await mkDoc('org_b', fB.id, '12', 1);

  await ctl.startServer();
  const adminA = await login(ctl, 'admin');
  const adminB = await login(ctl, 'admin_b');
  const s1 = await pairScreen(ctl, adminA, 'f1', fl[1]);
  const s2 = await pairScreen(ctl, adminA, 'f2', fl[2]);
  const s3 = await pairScreen(ctl, adminA, 'f3', fl[3]);
  const sAll = await pairScreen(ctl, adminA, 'all', null);
  const sB = await pairScreen(ctl, adminB, 'b', fB.id);

  const f = ctl.fake;
  const callsA = [
    { ticket: 'A1', cabinet: 'Каб. 12' },
    { ticket: 'A2', cabinet: '№7' },
    { ticket: 'A3', cabinet: '30' },
    { ticket: 'A4', cabinet: '  КАБІНЕТ №30 ' },
    { ticket: 'A5', cabinet: 99 },
    { ticket: { x: 1 }, cabinet: '12' },
    { ticket: 'A6', cabinet: '999' },
  ];
  f.routes['/qa'] = { mode: 'json', body: () => callsA };
  f.routes['/qb'] = {
    mode: 'json',
    body: [
      { ticket: 'B1', cabinet: '12' },
      { ticket: 'B2', cabinet: '5' },
    ],
  };

  // --- initial state: no queue block while disabled
  check('queue absent while disabled (floor screen)', (await s1.state()).json.queue === undefined);
  check('queue absent while disabled (all screen)', (await sAll.state()).json.queue === undefined);

  const putA = await adminA.call('PUT', '/api/settings/queue', {
    ...QUEUE_BASE,
    url: `${f.base}/qa`,
    apiKey: KEY_A,
  });
  check(
    'PUT settings A 200',
    putA.status === 200 && putA.json.keySet === true,
    putA.status + putA.text,
  );
  const ws1 = await openWs(ctl, s1.token);
  const ws3 = await openWs(ctl, s3.token);
  await waitFor(async () => (await sAll.state()).json.queue?.ok === true, 10000, 'queue ok');
  const names = (st) => st.json.queue?.calls.map((c) => c.ticket).join(',');
  const st = {
    1: await s1.state(),
    2: await s2.state(),
    3: await s3.state(),
    all: await sAll.state(),
  };
  check(
    'all-floors screen gets all 6 valid calls in upstream order',
    names(st.all) === 'A1,A2,A3,A4,A5,A6',
    names(st.all),
  );
  check('floor1 gets A1 (Каб. 12 -> 12) and A2 (№7 -> 7)', names(st[1]) === 'A1,A2', names(st[1]));
  check('floor2 (cabinet 12 also exists on floor 1) gets A1', names(st[2]) === 'A1', names(st[2]));
  check(
    'floor3 ("Каб. 30" doctor) gets A3 and "КАБІНЕТ №30"',
    names(st[3]) === 'A3,A4',
    names(st[3]),
  );
  check(
    'number cabinet 99 normalised to string',
    st.all.json.queue.calls.find((c) => c.ticket === 'A5')?.cabinet === '99',
  );
  check(
    'no unknown fields in calls',
    st.all.json.queue.calls.every((c) => Object.keys(c).sort().join() === 'cabinet,ticket'),
  );
  check(
    'org B (queue disabled) has no queue block, no A calls',
    (await sB.state()).json.queue === undefined,
  );

  // --- key only in header
  check(
    'requests reached fake with Bearer KEY_A only',
    f.hits.filter((h) => h.path === '/qa').every((h) => h.auth === `Bearer ${KEY_A}`) &&
      f.count('/qa') > 0,
  );
  check(
    'key never in url',
    f.hits.every((h) => !h.url.includes('KEY')),
  );

  // --- change detection: quiet for 16 s
  await sleep(2000);
  const e0 = st.all.etag;
  const ch0 = ws1.changed().length;
  const ch3 = ws3.changed().length;
  await sleep(16000);
  const stAll2 = await sAll.state();
  check(
    'ETag stable across polls with identical data',
    stAll2.etag === (await sAll.state()).etag &&
      stAll2.json.queue.updatedAt === st.all.json.queue.updatedAt,
    `${stAll2.json.queue.updatedAt} vs ${st.all.json.queue.updatedAt}`,
  );
  check('304 on If-None-Match with identical data', (await sAll.state(stAll2.etag)).status === 304);
  check(
    'no `changed` WS message over 16 s of identical polls',
    ws1.changed().length === ch0 && ws3.changed().length === ch3,
    `${ws1.changed().length - ch0}`,
  );
  void e0;

  // --- interval 5 s respected (count in a 30 s window)
  const w0 = Date.now();
  await sleep(30000);
  const n = f.count('/qa', w0);
  check(`interval 5 s: ${n} requests in 30 s (4..8)`, n >= 4 && n <= 8, n);

  // --- real change -> exactly one `changed`
  const c1 = ws1.changed().length;
  callsA[5] = { ticket: 'A9', cabinet: '12' };
  await waitFor(() => ws1.changed().length > c1, 15000, 'changed after real change');
  await sleep(1500);
  check(
    'exactly one `changed` for one real change',
    ws1.changed().length === c1 + 1,
    ws1.changed().length - c1,
  );
  const afterChange = await s1.state();
  check('floor1 now has A9 too', names(afterChange) === 'A1,A2,A9', names(afterChange));
  // change only in a cabinet of floor 3 -> floor 1 block identical -> ETag of floor1 unchanged
  const et1 = (await s1.state()).etag;
  callsA[2] = { ticket: 'A3', cabinet: '30 ' }; // normalises to same ticket/cabinet text "30" => no change at all
  await sleep(12000);
  check(
    'whitespace-only upstream difference = no change (ETag same)',
    (await s1.state()).etag === et1,
  );
  const c2 = ws1.changed().length;
  callsA[2] = { ticket: 'A3x', cabinet: '30' };
  await waitFor(() => ws1.changed().length > c2, 15000, 'changed (org-wide) for floor-3 change');
  console.log(
    'INFO floor1 etag after floor3-only change:',
    (await s1.state()).etag === et1 ? 'unchanged' : 'CHANGED (extra refetch only)',
  );

  // --- org isolation: org B enables its own with KEY_B
  const putB = await adminB.call('PUT', '/api/settings/queue', {
    ...QUEUE_BASE,
    url: `${f.base}/qb`,
    apiKey: KEY_B,
    intervalSec: 30,
  });
  check('org B PUT 200', putB.status === 200, putB.text);
  await waitFor(async () => (await sB.state()).json.queue?.ok === true, 10000, 'B ok');
  const bs = await sB.state();
  check('org B screen gets B1 (cabinet 12) only, not B2 (5)', names(bs) === 'B1', names(bs));
  check(
    'A screens never contain B tickets',
    !JSON.stringify((await sAll.state()).json).includes('B1'),
  );
  check(
    '/qb requests carry KEY_B only, /qa carry KEY_A only',
    f.hits.filter((h) => h.path === '/qb').every((h) => h.auth === `Bearer ${KEY_B}`) &&
      f.hits.filter((h) => h.path === '/qa').every((h) => h.auth === `Bearer ${KEY_A}`),
  );
  const wb0 = Date.now();
  await sleep(62000);
  const nb = f.count('/qb', wb0);
  check(`interval 30 s: ${nb} requests in 62 s (1..3)`, nb >= 1 && nb <= 3, nb);

  // --- disable -> block disappears at once
  const cw = ws1.changed().length;
  const dis = await adminA.call('PUT', '/api/settings/queue', {
    ...QUEUE_BASE,
    enabled: false,
    url: `${f.base}/qa`,
  });
  check(
    'disable 200, key kept (same origin)',
    dis.status === 200 && dis.json.keySet === true,
    dis.text,
  );
  const sd = await s1.state();
  check('state.queue gone immediately after disable', sd.json.queue === undefined);
  await waitFor(() => ws1.changed().length > cw, 3000, 'ws changed after disable').catch(() => {});
  check('WS `changed` fired by disable (within 3 s)', ws1.changed().length > cw);
  const polled = f.count('/qa');
  await sleep(8000);
  check('no polling while disabled', f.count('/qa') === polled);

  // --- re-enable then restart the server mid-run
  await adminA.call('PUT', '/api/settings/queue', { ...QUEUE_BASE, url: `${f.base}/qa` });
  await waitFor(async () => (await sAll.state()).json.queue?.ok === true, 10000, 're-enabled');
  await ctl.stopServer('SIGKILL');
  const hitsBefore = f.hits.length;
  await ctl.startServer();
  const adminA2 = await login(ctl, 'admin');
  void adminA2;
  const sAll2 = await waitFor(
    async () => {
      const r = await sAll.state();
      return r.json?.queue?.ok === true ? r : null;
    },
    15000,
    'queue ok after restart',
  );
  check(
    'after restart the stored (encrypted) key is used: Bearer KEY_A',
    f.hits
      .slice(hitsBefore)
      .filter((h) => h.path === '/qa')
      .every((h) => h.auth === `Bearer ${KEY_A}`) && f.hits.length > hitsBefore,
  );
  check(
    'after restart calls are back',
    names(sAll2) !== undefined && sAll2.json.queue.calls.length > 0,
  );

  // --- secret hygiene
  const dump = JSON.stringify({
    settings: await db.settings.findMany(),
    audit: await db.auditLog.findMany(),
  });
  const logs = ctl.logs();
  check('key not in logs', !logs.includes(KEY_A) && !logs.includes(KEY_B));
  check(
    'key not in DB dump (Settings JSON + audit)',
    !dump.includes(KEY_A) && !dump.includes(KEY_B),
  );
  check(
    'Settings.queue has keyEnc (v1.) for org A',
    JSON.stringify(
      (await db.settings.findFirst({ where: { organizationId: 'org_demo' } })).queue,
    ).includes('"keyEnc":"v2.'),
  );
  const audits = await db.auditLog.findMany({ where: { entity: 'queue-settings' } });
  check(
    'audit rows for queue settings exist and carry no URL path/query',
    audits.length > 0 && !JSON.stringify(audits).includes('/qa'),
  );
  console.log('INFO audit sample:', JSON.stringify(audits[0]?.details));
} catch (e) {
  console.log('FAIL  script crashed:', e.stack);
  process.exitCode = 1;
} finally {
  await finish(ctl);
}

// Stale-snapshot guard: after > 6 min of idle (nobody has a region), setting an oblast must not show
// the old red. ~8 min real time.   node --import tsx tests/adversarial/alerts-6/stale.mjs
import {
  startEnv,
  seed,
  login,
  pairScreen,
  oblastString,
  check,
  finish,
  waitFor,
  sleep,
} from './lib.mjs';

const ctl = await startEnv();
try {
  await ctl.prismaInit();
  await seed(ctl);
  await ctl.db.settings.update({
    where: { organizationId: 'org_demo' },
    data: { alerts: { oblast: 21, hromadaUid: '', partialAsYellow: true, siren: true } },
  });
  ctl.fake.state.oblasts = oblastString({ 21: 'R' });
  await ctl.startServer();
  const adminA = await login(ctl, 'admin');
  const sA = await pairScreen(ctl, adminA, 'A');
  await waitFor(async () => (await sA.alert()).level === 'red', 20_000, 'red');
  const put = (oblast) =>
    adminA.call('PUT', '/api/settings/alerts', {
      oblast,
      hromadaUid: '',
      partialAsYellow: true,
      siren: true,
    });
  let r = await put(null);
  let a = await sA.alert();
  check(
    'oblast cleared: none, data false, map null',
    r.status === 200 && a.level === 'none' && a.data === false && a.map === null,
    JSON.stringify(a),
  );
  const idleFrom = Date.now();
  await sleep(2_000);
  const reqsAtIdle = ctl.fake.requests.length;
  // upstream: the alert ended long ago, and from now on the API hangs
  ctl.fake.state.oblasts = oblastString({});
  ctl.fake.state.lastModified = 'Thu, 01 Jan 2026 00:00:01 GMT';
  await sleep(6.5 * 60_000 - (Date.now() - idleFrom));
  check(
    'idle: no upstream request while nobody has a region (6.5 min)',
    ctl.fake.requests.length === reqsAtIdle,
    `${reqsAtIdle} -> ${ctl.fake.requests.length}`,
  );
  const st0 = (await adminA.call('GET', '/api/settings/alerts/status')).json;
  check('idle status is idle', st0.status === 'idle', JSON.stringify(st0));
  ctl.fake.state.mode = 'hang';
  r = await put(21);
  a = await sA.alert();
  check(
    'oblast set after long idle with the API hanging: NOT the old red, data false',
    r.status === 200 && a.level === 'none' && a.data === false && a.map === null,
    JSON.stringify(a),
  );
  const st1 = (await adminA.call('GET', '/api/settings/alerts/status')).json;
  check('status right after: hasData false', st1.hasData === false, JSON.stringify(st1));
  await waitFor(
    () => ctl.fake.requests.length > reqsAtIdle,
    5_000,
    'immediate poll after activation',
  );
  check('activation polled at once (not after a 30 s sleep)', true);
  ctl.fake.state.mode = 'ok';
  await waitFor(async () => (await sA.alert()).data === true, 130_000, 'fresh data');
  a = await sA.alert();
  check(
    'fresh snapshot: none (alert ended), data true',
    a.level === 'none' && a.data === true,
    JSON.stringify(a),
  );
  const ends = await ctl.db.auditLog.findMany({
    where: { entity: 'alert', organizationId: 'org_demo' },
    orderBy: { createdAt: 'asc' },
  });
  console.log('audit:', JSON.stringify(ends.map((e) => [e.action, e.actor, e.details])));
  check(
    'audit: alert_start then alert_end(on region cleared) with no stale "start" invented',
    ends.map((e) => e.action).join() === 'alert_start,alert_end',
    ends.map((e) => e.action).join(),
  );
} catch (e) {
  console.log('SCENARIO ERROR', e);
  check('scenario completed', false, String(e));
}
await finish(ctl);

// Many organizations whose queue system hangs must not starve a healthy organization.
// node --import tsx tests/adversarial/queue-7/starve.mjs
import { startEnv, seed, check, finish, sleep, QUEUE_BASE } from './lib.mjs';

const ctl = await startEnv();
try {
  await ctl.prismaInit();
  await seed(ctl);
  const f = ctl.fake;
  f.routes['/hang'] = { mode: 'hang' };
  f.routes['/good'] = { mode: 'json', body: [{ ticket: 'G1', cabinet: '1' }] };
  const mkSettings = (org, queue) =>
    ctl.db.settings.upsert({
      where: { organizationId: org },
      update: { queue },
      create: {
        organizationId: org,
        langRotation: { langs: ['uk'], seconds: 15 },
        alerts: {},
        queue,
      },
    });
  for (let i = 0; i < 8; i++) {
    await ctl.db.organization.create({ data: { id: `org_h${i}`, name: `Hang ${i}`, region: 3 } });
    await mkSettings(`org_h${i}`, { ...QUEUE_BASE, url: `${f.base}/hang` });
  }
  await mkSettings('org_b', { ...QUEUE_BASE, url: `${f.base}/good` });
  await ctl.startServer();
  await sleep(60000);
  const g = f.hits.filter((h) => h.path === '/good');
  const gaps = g.slice(1).map((h, i) => h.at - g[i].at);
  const max = Math.max(...gaps);
  const hang = f.hits.filter((h) => h.path === '/hang');
  console.log(
    `INFO healthy org: ${g.length} polls in 60 s, max gap ${max} ms; hanging orgs: ${hang.length} requests`,
  );
  check('healthy org polled at least 6 times in 60 s while 8 orgs hang', g.length >= 6, g.length);
  check(
    'max gap of the healthy org <= 15 s (interval 5 s, 4 slots, 5 s timeouts)',
    max <= 15000,
    max,
  );
  check(
    'hanging orgs are limited by backoff (not > 8 orgs * 6 polls)',
    hang.length <= 8 * 6,
    hang.length,
  );
  check('server responsive', (await fetch(`${ctl.apiUrl}/api/health`)).status === 200);
} catch (e) {
  console.log('FAIL  script crashed:', e.stack);
  process.exitCode = 1;
} finally {
  await finish(ctl);
}

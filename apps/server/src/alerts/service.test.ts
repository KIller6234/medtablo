import { ALERT_OBLAST_REGION_IDS, type PlayerAlert } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuditWriter } from '../audit/index.js';
import { createPrisma, type PrismaClient } from '../db.js';
import { createRequestBudget } from './budget.js';
import { QUIET, alertEntry, startFakeUpstream, type FakeUpstream } from './fake-upstream.js';
import { REGIONS } from './regions/regions.js';
import { createAlertsService, type AlertsService } from './service.js';
import { createAlertsClient } from './upstream.js';

const KHARKIV = 21;
const KYIV_OBLAST = 10;
const LVIV = 13;
/** Provider answer for oblast slots: R/Y = an oblast-level alert, P = one district alerted (partial). */
function withOblast(o: Record<number, 'R' | 'Y' | 'P'>): unknown[] {
  return Object.entries(o).map(([slot, ch]) => {
    const id = ALERT_OBLAST_REGION_IDS[Number(slot)]!;
    if (ch === 'P') {
      const d = REGIONS.children(id).find((c) => REGIONS.get(c)?.type === 'District')!;
      return alertEntry(d, 'Red', { regionType: 'District' });
    }
    return alertEntry(id, ch === 'R' ? 'Red' : 'Yellow');
  });
}
/** The 27-character map the service must produce (U for Crimea and Sevastopol). */
const mapOf = (o: Record<number, string> = {}): string =>
  Array.from({ length: 27 }, (_, i) => o[i] ?? (i === 0 || i === 18 ? 'U' : 'N')).join('');
const T0 = Date.UTC(2026, 11, 6, 10, 0, 0);

let db: PrismaClient;
let up: FakeUpstream;
let orgs: { a: string; b: string; c: string };
let extraOrgs: string[] = [];
const logs: string[] = [];
let now = T0;
let touched: string[] = [];
let svc: AlertsService;
const noop = () => undefined;
const log = {
  info: (...a: unknown[]) => void logs.push(JSON.stringify(a)),
  warn: (...a: unknown[]) => void logs.push(JSON.stringify(a)),
  error: (...a: unknown[]) => void logs.push(JSON.stringify(a)),
  debug: noop,
};

async function setSettings(id: string, alerts: unknown) {
  await db.settings.upsert({
    where: { organizationId: id },
    update: { alerts: alerts as object },
    create: { organizationId: id, langRotation: {}, alerts: alerts as object, queue: {} },
  });
}

function make(over: Partial<Parameters<typeof createAlertsService>[0]> = {}) {
  const client = createAlertsClient({ baseUrl: up.url, token: up.state.token, deadlineMs: 300 });
  svc = createAlertsService({
    db,
    client,
    changes: {
      touch: (id: string) => {
        touched.push(id);
        // The state must already be updated when the boards are told (ADR 0012).
        seenAtTouch.push(svc.peek(id));
      },
    },
    audit: createAuditWriter(db, log as never),
    onlyOrganizations: Object.values(orgs).concat(extraOrgs),
    now: () => now,
    log: log as never,
    budget: createRequestBudget({ now: () => now }),
    ...over,
  });
  return svc;
}
const seenAtTouch: (PlayerAlert | null)[] = [];

beforeAll(async () => {
  db = createPrisma(undefined, { poolMax: 5, maxWaitMs: 15_000 });
  up = await startFakeUpstream();
  const mk = async (n: string) =>
    (await db.organization.create({ data: { name: `alerts-svc ${n}` } })).id;
  orgs = { a: await mk('a'), b: await mk('b'), c: await mk('c') };
}, 120_000);
afterAll(async () => {
  const ids = Object.values(orgs);
  await db.auditLog.deleteMany({ where: { organizationId: { in: ids } } });
  await db.settings.deleteMany({ where: { organizationId: { in: ids } } });
  await db.organization.deleteMany({ where: { id: { in: ids } } });
  await up.close();
});
beforeEach(async () => {
  await svc?.stop();
  now = T0;
  touched = [];
  seenAtTouch.length = 0;
  logs.length = 0;
  up.requests.length = 0;
  up.state.mode = 'ok';
  delete up.state.retryAfter;
  up.state.alerts = QUIET;
  const ids = Object.values(orgs);
  await db.auditLog.deleteMany({ where: { organizationId: { in: ids } } });
  await db.settings.deleteMany({ where: { organizationId: { in: ids } } });
});

const audit = (id: string) =>
  db.auditLog.findMany({ where: { organizationId: id }, orderBy: { createdAt: 'asc' } });
const alertOf = async (id: string) => (await svc.playerAlert(id))!;

describe('computing the level for organizations', () => {
  it('red in the organization oblast: level, since, map, data; the boards are told once', async () => {
    await setSettings(orgs.a, {
      oblast: KHARKIV,
      regionId: '',
      partialAsYellow: true,
      siren: true,
    });
    up.state.alerts = withOblast({ [KHARKIV]: 'R' });
    make();
    await svc.start({ loop: false });
    const delay = await svc.runCycle();
    expect(delay).toBe(30_000);
    const a = await alertOf(orgs.a);
    expect(a).toMatchObject({
      level: 'red',
      source: 'api',
      data: true,
      oblast: KHARKIV,
      since: new Date(T0).toISOString(),
      clearedAt: null,
      siren: true,
    });
    expect(a.map).toBe(mapOf({ [KHARKIV]: 'R' }));
    expect(touched).toEqual([orgs.a]);
    expect(seenAtTouch[0]).toMatchObject({ level: 'red' }); // updated BEFORE the notification
    // nothing changed: no notification, no new request body work
    now += 30_000;
    await svc.runCycle();
    expect(touched).toEqual([orgs.a]);
    expect((await alertOf(orgs.a)).since).toBe(new Date(T0).toISOString());
  });

  it('one upstream request serves every organization of every region', async () => {
    await setSettings(orgs.a, {
      oblast: KHARKIV,
      regionId: '',
      partialAsYellow: true,
      siren: true,
    });
    await setSettings(orgs.b, {
      oblast: KHARKIV,
      regionId: '',
      partialAsYellow: true,
      siren: true,
    });
    await setSettings(orgs.c, {
      oblast: LVIV,
      regionId: '',
      partialAsYellow: false,
      siren: false,
    });
    up.state.alerts = withOblast({ [KHARKIV]: 'Y', [LVIV]: 'P' });
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    expect(up.requests.map((r) => r.path)).toEqual(['/api/v3/alerts']);
    expect((await alertOf(orgs.a)).level).toBe('yellow');
    expect((await alertOf(orgs.b)).level).toBe('yellow');
    // partial in Lviv, partialAsYellow off -> nothing, and its own siren flag
    expect(await alertOf(orgs.c)).toMatchObject({ level: 'none', siren: false, oblast: LVIV });
  });

  it('partial (P) is yellow only when the organization says so', async () => {
    await setSettings(orgs.a, { oblast: LVIV, partialAsYellow: true });
    await setSettings(orgs.b, { oblast: LVIV, partialAsYellow: false });
    up.state.alerts = withOblast({ [LVIV]: 'P' });
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    expect((await alertOf(orgs.a)).level).toBe('yellow');
    expect((await alertOf(orgs.b)).level).toBe('none');
  });

  it('an organization without a region configured never has an alert, and never errors', async () => {
    await setSettings(orgs.a, {});
    await setSettings(orgs.b, 'garbage');
    up.state.alerts = withOblast({ 0: 'R', [KHARKIV]: 'R' });
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    for (const id of [orgs.a, orgs.b]) {
      expect(await alertOf(id)).toMatchObject({
        level: 'none',
        oblast: null,
        data: false,
        map: null,
      });
    }
    expect(up.requests).toHaveLength(0); // nobody needs data: nothing is requested
    expect(svc.health().status).toBe('idle');
  });

  it('an organization without a Settings row is the same as unconfigured', async () => {
    make();
    await svc.start({ loop: false });
    expect(await alertOf(orgs.c)).toMatchObject({ level: 'none', oblast: null, data: false });
  });

  describe('a selected district/community', () => {
    const DISTRICT_ALERTED = '124'; // Kharkiv oblast, Kharkivskyi raion
    const DISTRICT_QUIET = '122'; // Kharkiv oblast, Chuhuivskyi raion

    it('its status overrides a partial oblast in BOTH directions; no selection follows the oblast', async () => {
      await setSettings(orgs.a, {
        oblast: KHARKIV,
        regionId: DISTRICT_ALERTED,
        partialAsYellow: false,
      });
      await setSettings(orgs.b, {
        oblast: KHARKIV,
        regionId: DISTRICT_QUIET,
        partialAsYellow: true,
      });
      await setSettings(orgs.c, { oblast: KHARKIV, regionId: '', partialAsYellow: true });
      // one district Red: the oblast is partial (P)
      up.state.alerts = [alertEntry(DISTRICT_ALERTED, 'Red', { regionType: 'District' })];
      make();
      await svc.start({ loop: false });
      await svc.runCycle();
      expect(up.requests).toHaveLength(1); // however many regions are selected: no extra request
      expect((await alertOf(orgs.a)).level).toBe('red'); // known R beats P-with-partialAsYellow-off
      expect((await alertOf(orgs.b)).level).toBe('none'); // known N beats P-with-partialAsYellow-on
      expect((await alertOf(orgs.c)).level).toBe('yellow'); // no selection: P -> yellow
      // the oblast turns red state-wide: every district below is red
      up.state.alerts = withOblast({ [KHARKIV]: 'R' });
      now += 30_000;
      await svc.runCycle();
      expect((await alertOf(orgs.b)).level).toBe('red');
      expect((await alertOf(orgs.c)).level).toBe('red');
    });

    it('a community inherits the alert of its district (the copy inside its entry is one alert)', async () => {
      await setSettings(orgs.a, { oblast: 3, regionId: '351', partialAsYellow: false }); // Nikopol
      up.state.alerts = [
        alertEntry('351', 'Red', {
          regionType: 'Community',
          inherited: [{ regionId: '47', level: 'Red' }],
        }),
      ];
      make();
      await svc.start({ loop: false });
      await svc.runCycle();
      expect((await alertOf(orgs.a)).level).toBe('red');
    });

    it('a selection that does not belong to the oblast or is unknown is ignored: the oblast decides', async () => {
      await setSettings(orgs.a, { oblast: KHARKIV, regionId: '351', partialAsYellow: true }); // Dnipro community
      await setSettings(orgs.b, { oblast: KHARKIV, regionId: '777777', partialAsYellow: true });
      up.state.alerts = withOblast({ [KHARKIV]: 'R' });
      make();
      await svc.start({ loop: false });
      await svc.runCycle();
      expect((await alertOf(orgs.a)).level).toBe('red');
      expect((await alertOf(orgs.b)).level).toBe('red');
    });

    it('a selection never sees another organization state (tenant isolation of derived state)', async () => {
      await setSettings(orgs.a, { oblast: KHARKIV, regionId: DISTRICT_ALERTED });
      await setSettings(orgs.b, { oblast: LVIV, regionId: '' });
      up.state.alerts = [alertEntry(DISTRICT_ALERTED, 'Red', { regionType: 'District' })];
      make();
      await svc.start({ loop: false });
      await svc.runCycle();
      await svc.idle();
      expect((await alertOf(orgs.a)).level).toBe('red');
      expect(await alertOf(orgs.b)).toMatchObject({ level: 'none', oblast: LVIV });
      expect((await audit(orgs.b)).filter((r) => r.entity === 'alert')).toEqual([]);
    });
  });

  it('Crimea and Sevastopol never get an alert, and show U on the map', async () => {
    await setSettings(orgs.a, { oblast: 0 });
    await setSettings(orgs.b, { oblast: 18 });
    up.state.alerts = [alertEntry('9999', 'Red')];
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    expect((await alertOf(orgs.a)).level).toBe('none');
    expect(await alertOf(orgs.b)).toMatchObject({ level: 'none', data: true, map: mapOf() });
  });

  it('only AIR counts: an ARTILLERY alert in the organization oblast shows nothing', async () => {
    await setSettings(orgs.a, { oblast: KHARKIV, partialAsYellow: true });
    up.state.alerts = [alertEntry('22', 'Red', { type: 'ARTILLERY' })];
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'none', data: true });
    expect(svc.health().ignoredTypes).toEqual({ ARTILLERY: 1 });
  });

  it('the map has every oblast with an alert, from the single response', async () => {
    await setSettings(orgs.a, { oblast: LVIV });
    up.state.alerts = withOblast({ [KHARKIV]: 'R', [KYIV_OBLAST]: 'Y', 3: 'P' });
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    expect((await alertOf(orgs.a)).map).toBe(mapOf({ [KHARKIV]: 'R', [KYIV_OBLAST]: 'Y', 3: 'P' }));
  });

  it('"ingest" is the single evaluation entry: a pushed snapshot re-evaluates everyone, counters untouched', async () => {
    await setSettings(orgs.a, { oblast: KHARKIV });
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    const before = svc.health();
    svc.ingest({ alerts: [{ regionId: '22', type: 'AIR', levels: ['Red'] }], entries: 1 }, 'push');
    expect((await alertOf(orgs.a)).level).toBe('red');
    expect(svc.health().lastSuccessAt).toBe(before.lastSuccessAt);
    expect(up.requests).toHaveLength(1); // no request was made
  });
});

describe('request budget and granularity', () => {
  it('one request per cycle serves any number of organizations and regions', async () => {
    const ids: string[] = [];
    extraOrgs = [];
    try {
      for (let i = 0; i < 6; i++) {
        const id = (await db.organization.create({ data: { name: `alerts-svc g${i}` } })).id;
        extraOrgs.push(id);
        ids.push(id);
        await setSettings(id, { oblast: [KHARKIV, LVIV, KYIV_OBLAST][i % 3], regionId: '' });
      }
      await setSettings(orgs.a, { oblast: KHARKIV, regionId: '124' });
      make();
      await svc.start({ loop: false });
      for (let i = 0; i < 4; i++) {
        await svc.runCycle();
        now += 30_000;
      }
      expect(up.requests).toHaveLength(4); // 1 per cycle, never per organization or region
      expect(new Set(up.requests.map((r) => r.path))).toEqual(new Set(['/api/v3/alerts']));
      await svc.stop();
    } finally {
      await db.settings.deleteMany({ where: { organizationId: { in: extraOrgs } } });
      await db.auditLog.deleteMany({ where: { organizationId: { in: extraOrgs } } });
      await db.organization.deleteMany({ where: { id: { in: extraOrgs } } });
      extraOrgs = [];
    }
  });

  it.each([1, 2, 6])(
    'never more than %i upstream requests in any rolling minute, however often it is called',
    async (max) => {
      await setSettings(orgs.a, { oblast: KHARKIV });
      make({ budget: createRequestBudget({ max, now: () => now }) });
      await svc.start({ loop: false });
      const times: number[] = [];
      for (let i = 0; i < 300; i++) {
        const before = up.requests.length;
        await svc.runCycle();
        for (let k = before; k < up.requests.length; k++) times.push(now);
        now += 3_000; // a bug calling it ten times as fast as it should
      }
      expect(times.length).toBeGreaterThan(10);
      for (const t of times) {
        expect(times.filter((x) => x >= t && x < t + 60_000).length).toBeLessThanOrEqual(max);
      }
    },
  );

  it('the default governor is 2 a minute and a refused cycle makes no request', async () => {
    await setSettings(orgs.a, { oblast: KHARKIV });
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    await svc.runCycle(); // immediately: the 2nd slot
    const third = await svc.runCycle(); // the 3rd inside the same minute: refused
    expect(up.requests).toHaveLength(2);
    expect(third).toBeGreaterThanOrEqual(1000);
    expect(third).toBeLessThanOrEqual(60_000);
  });

  it('a normal run asks twice a minute at the 30 s interval', async () => {
    await setSettings(orgs.a, { oblast: KHARKIV });
    make();
    await svc.start({ loop: false });
    for (let i = 0; i < 20; i++) {
      expect(await svc.runCycle()).toBe(30_000);
      now += 30_000;
    }
    expect(up.requests).toHaveLength(20);
  });
});

describe('failure scenarios', () => {
  beforeEach(async () => {
    await setSettings(orgs.a, { oblast: KHARKIV, partialAsYellow: true, siren: true });
  });

  it('no token: status no_token, no requests, no timer, the board says "no data"', async () => {
    make({ client: null });
    await svc.start();
    expect(svc.health()).toMatchObject({ status: 'no_token', hasData: false });
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'none', data: false, map: null });
    expect(up.requests).toHaveLength(0);
    expect(svc.loopRunning()).toBe(false);
  });

  it.each([401, 403])(
    '%i: no data at once, the error is surfaced, retried only every 5 min',
    async (code) => {
      up.state.mode = code === 401 ? 'unauthorized' : 'forbidden';
      make();
      await svc.start({ loop: false });
      const delay = await svc.runCycle();
      expect(svc.health()).toMatchObject({
        status: 'no_data',
        hasData: false,
        consecutiveErrors: 1,
        lastError: { kind: 'auth', httpStatus: code },
      });
      expect(delay).toBe(300_000);
      expect(await alertOf(orgs.a)).toMatchObject({ level: 'none', data: false, map: null });
      // the key is fixed: recovery on the next success
      up.state.mode = 'ok';
      up.state.alerts = withOblast({ [KHARKIV]: 'Y' });
      now += delay;
      expect(await svc.runCycle()).toBe(30_000);
      expect(svc.health()).toMatchObject({ status: 'ok', hasData: true, consecutiveErrors: 0 });
      expect(svc.health().lastError).toMatchObject({ kind: 'auth' }); // kept after recovery, with its time
      expect((await alertOf(orgs.a)).level).toBe('yellow');
    },
  );

  it('a rejected key does not drop a running alert', async () => {
    up.state.alerts = withOblast({ [KHARKIV]: 'R' });
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    up.state.mode = 'unauthorized';
    now += 30_000;
    expect(await svc.runCycle()).toBe(300_000);
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', data: false, map: null });
  });

  describe('429', () => {
    it('waits 60 s without a Retry-After, honours a longer one, caps at 5 min', async () => {
      up.state.mode = 'too_many';
      make();
      await svc.start({ loop: false });
      expect(await svc.runCycle()).toBe(60_000);
      expect(svc.health().lastError).toMatchObject({ kind: 'rate_limit', httpStatus: 429 });
      up.state.retryAfter = 200;
      now += 60_000;
      expect(await svc.runCycle()).toBe(200_000);
      up.state.retryAfter = 10; // shorter than the provider's own "wait 60 seconds": 60 s
      now += 200_000;
      expect(await svc.runCycle()).toBe(60_000);
      up.state.retryAfter = 99_999;
      now += 60_000;
      expect(await svc.runCycle()).toBe(300_000);
      expect(logs.join('\n')).not.toContain('exceeded'); // the text/plain body is never read
    });

    it('is not counted as a broken feed; the first one keeps the data, repeats end it', async () => {
      up.state.alerts = withOblast({ [KHARKIV]: 'R' });
      make();
      await svc.start({ loop: false });
      await svc.runCycle();
      up.state.mode = 'too_many';
      now += 60_000;
      await svc.runCycle();
      expect(svc.health()).toMatchObject({
        status: 'degraded',
        consecutiveErrors: 0,
        hasData: true,
      });
      expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', data: true });
      for (let i = 0; i < 3; i++) {
        now += 60_000;
        await svc.runCycle();
      }
      expect(svc.health()).toMatchObject({
        status: 'no_data',
        consecutiveErrors: 0,
        hasData: false,
      });
      expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', data: false, map: null });
    });

    it('doubles the interval until 10 polls in a row succeed, then restores it', async () => {
      make();
      await svc.start({ loop: false });
      expect(await svc.runCycle()).toBe(30_000);
      up.state.mode = 'too_many';
      now += 30_000;
      await svc.runCycle();
      up.state.mode = 'ok';
      expect(svc.health().effectiveIntervalSec).toBe(60);
      const delays: number[] = [];
      for (let i = 0; i < 10; i++) {
        now += 60_000;
        delays.push(await svc.runCycle());
      }
      expect(delays.slice(0, 9).every((d) => d === 60_000)).toBe(true);
      expect(delays[9]).toBe(30_000); // the 10th good poll restores the interval
      expect(svc.health().effectiveIntervalSec).toBe(30);
    });

    it('a new 429 inside the slow period restarts the count', async () => {
      make();
      await svc.start({ loop: false });
      up.state.mode = 'too_many';
      await svc.runCycle();
      up.state.mode = 'ok';
      for (let i = 0; i < 5; i++) {
        now += 60_000;
        await svc.runCycle();
      }
      up.state.mode = 'too_many';
      now += 60_000;
      await svc.runCycle();
      up.state.mode = 'ok';
      for (let i = 0; i < 9; i++) {
        now += 60_000;
        await svc.runCycle();
      }
      expect(svc.health().effectiveIntervalSec).toBe(60); // only 9 good polls since the last 429
    });

    it('the snapshot guard is 3 to 5 min: an older snapshot is not data', async () => {
      make();
      await svc.start({ loop: false });
      await svc.runCycle();
      up.state.mode = 'too_many';
      now += 150_000;
      await svc.runCycle();
      expect(svc.health().hasData).toBe(true);
      now += 31_000; // just over 3 minutes since the last good answer
      expect(svc.health().hasData).toBe(false);
    });
  });

  it.each([
    'hang',
    'stall_body',
    'garbage',
    'wrong_shape',
    'bad_entry',
    'server_error',
    'cloudflare_html',
    'drop',
    'huge',
    'bomb',
    'redirect',
  ] as const)(
    '%s: backoff 30 -> 60 -> 120 s -> ... 5 min, "no data" from the 3rd error, recovery resets',
    async (mode) => {
      up.state.mode = mode;
      make();
      await svc.start({ loop: false });
      const delays: number[] = [];
      for (let i = 0; i < 6; i++) {
        delays.push(await svc.runCycle());
        now += delays.at(-1)!;
        if (i === 0) expect(svc.health()).toMatchObject({ status: 'degraded', hasData: false });
        if (i === 2) expect(svc.health().status).toBe('no_data');
      }
      expect(delays).toEqual([30_000, 60_000, 120_000, 240_000, 300_000, 300_000]);
      up.state.mode = 'ok';
      up.state.alerts = withOblast({ [KHARKIV]: 'R' });
      expect(await svc.runCycle()).toBe(30_000);
      expect(svc.health()).toMatchObject({ status: 'ok', consecutiveErrors: 0, hasData: true });
    },
  );

  it('1-2 errors after a success keep using the last data (it is minutes old at most)', async () => {
    up.state.alerts = withOblast({ [KHARKIV]: 'R' });
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    up.state.mode = 'server_error';
    now += 30_000;
    await svc.runCycle();
    expect(svc.health()).toMatchObject({ status: 'degraded', hasData: true });
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', data: true });
  });

  it('a running alert is NOT dropped by errors: the map says no data, the alert stays', async () => {
    up.state.alerts = withOblast({ [KHARKIV]: 'R' });
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    up.state.mode = 'hang';
    for (let i = 0; i < 5; i++) {
      now += 60_000;
      await svc.runCycle();
    }
    expect(svc.health().status).toBe('no_data');
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', data: false, map: null });
    // only answers without it end it (two in a row)
    up.state.mode = 'ok';
    up.state.alerts = QUIET;
    now += 60_000;
    await svc.runCycle();
    expect((await alertOf(orgs.a)).level).toBe('red');
    now += 60_000;
    await svc.runCycle();
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'none', data: true });
  });

  it('a held alert is dropped after the hold limit (a dead feed must not leave a red wall forever)', async () => {
    up.state.alerts = withOblast({ [KHARKIV]: 'R' });
    make({ holdMaxMs: 2 * 3_600_000 });
    await svc.start({ loop: false });
    await svc.runCycle();
    up.state.mode = 'server_error';
    for (let i = 0; i < 20; i++) {
      now += 300_000; // 100 minutes
      await svc.runCycle();
    }
    expect((await alertOf(orgs.a)).level).toBe('red');
    for (let i = 0; i < 6; i++) {
      now += 300_000; // past 2 h
      await svc.runCycle();
    }
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'none', data: false });
    await svc.idle();
    const rows = await audit(orgs.a);
    expect(rows.map((r) => r.action)).toEqual(['alert_start', 'alert_end']);
    expect(rows[1]!.details).toMatchObject({ reason: 'stale' });
  });

  it('a database error while reading configs keeps the last configs and the loop alive', async () => {
    up.state.alerts = withOblast({ [KHARKIV]: 'R' });
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    const spy = vi.spyOn(db.settings, 'findMany').mockRejectedValueOnce(new Error('db down'));
    now += 30_000;
    await expect(svc.runCycle()).resolves.toBeGreaterThan(0);
    spy.mockRestore();
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red' });
  });

  it('the key never reaches the logs, the status or the player block', async () => {
    for (const mode of ['unauthorized', 'too_many', 'server_error', 'garbage', 'drop'] as const) {
      now += 120_000; // the governor counts per rolling minute
      up.state.mode = mode;
      make();
      await svc.start({ loop: false });
      await svc.runCycle();
      await svc.stop();
    }
    const blob = JSON.stringify([logs, svc.health(), await alertOf(orgs.a)]);
    expect(blob).not.toContain(up.state.token);
    expect(blob.toLowerCase()).not.toContain('bearer');
    expect(blob).not.toContain('Unauthorized');
  });
});

describe('alert events and the journal', () => {
  beforeEach(async () => {
    await setSettings(orgs.a, { oblast: KHARKIV, partialAsYellow: true, siren: true });
  });

  it('start, level change and end are recorded with source, level and duration', async () => {
    make();
    await svc.start({ loop: false });
    up.state.alerts = withOblast({ [KHARKIV]: 'Y' });
    await svc.runCycle();
    now += 120_000;
    up.state.alerts = withOblast({ [KHARKIV]: 'R' });
    await svc.runCycle();
    now += 150_000;
    up.state.alerts = QUIET;
    await svc.runCycle();
    now += 30_000;
    await svc.runCycle(); // the second quiet poll ends it
    await svc.idle();
    const rows = await audit(orgs.a);
    expect(rows.map((r) => r.action)).toEqual(['alert_start', 'alert_change', 'alert_end']);
    expect(rows[0]).toMatchObject({ actor: 'system', entity: 'alert' });
    expect(rows.map((r) => r.actorType)).toEqual(['system', 'system', 'system']);
    expect(rows[0]!.details).toMatchObject({ level: 'yellow', source: 'api' });
    expect(rows[1]!.details).toMatchObject({ from: 'yellow', level: 'red', source: 'api' });
    expect(rows[2]!.details).toMatchObject({
      from: 'red',
      level: 'none',
      durationSec: 300,
      source: 'api',
    });
    // the "clear" moment is data for the 60 s screen
    expect(await alertOf(orgs.a)).toMatchObject({
      level: 'none',
      since: null,
      clearedAt: new Date(now).toISOString(),
    });
  });

  it('only the organization of the region gets events', async () => {
    await setSettings(orgs.b, { oblast: LVIV });
    make();
    await svc.start({ loop: false });
    up.state.alerts = withOblast({ [KHARKIV]: 'R' });
    await svc.runCycle();
    await svc.idle();
    expect((await audit(orgs.a)).length).toBe(1);
    expect(await audit(orgs.b)).toEqual([]);
    // B only learned that data arrived (map), never an alert: its level and journal are untouched
    expect(await alertOf(orgs.b)).toMatchObject({ level: 'none', data: true });
  });

  it('a new alert after a clear resets clearedAt and sets a new since', async () => {
    make();
    await svc.start({ loop: false });
    up.state.alerts = withOblast({ [KHARKIV]: 'R' });
    await svc.runCycle();
    now += 60_000;
    up.state.alerts = QUIET;
    await svc.runCycle();
    now += 60_000;
    await svc.runCycle();
    now += 10_000;
    // The provider dates the new alert now (R2.2: `since` is the provider's time, not the old one).
    up.state.alerts = [
      alertEntry(ALERT_OBLAST_REGION_IDS[KHARKIV]!, 'Yellow', {
        createdAt: new Date(now).toISOString(),
      }),
    ];
    await svc.runCycle();
    expect(await alertOf(orgs.a)).toMatchObject({
      level: 'yellow',
      clearedAt: null,
      since: new Date(now).toISOString(),
    });
  });
});

describe('test mode hook (6.6 builds the UI on it)', () => {
  beforeEach(async () => {
    await setSettings(orgs.a, { oblast: KHARKIV });
    await setSettings(orgs.b, { oblast: KHARKIV });
  });

  it('a test alert shows on its organization only, with source test, a journal row, a notification', async () => {
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    touched = [];
    await svc.setTest(orgs.a, 'red', { actor: 'admin1', userId: 'u1', ip: '203.0.113.5' });
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', source: 'test', data: true });
    expect(await alertOf(orgs.b)).toMatchObject({ level: 'none', source: 'api' });
    expect(touched).toEqual([orgs.a]);
    await svc.setTest(orgs.a, null, { actor: 'admin1', userId: 'u1', ip: '203.0.113.5' });
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'none', source: 'api' });
    expect((await alertOf(orgs.a)).clearedAt).toBe(new Date(now).toISOString());
    await svc.idle();
    const rows = await audit(orgs.a);
    expect(rows.map((r) => r.action)).toEqual(['alert_start', 'alert_end']);
    expect(rows[0]).toMatchObject({ actor: 'admin1', userId: 'u1', ip: '203.0.113.5' });
    expect(rows.map((r) => r.actorType)).toEqual(['client', 'client']);
    expect(rows[0]!.details).toMatchObject({ source: 'test', level: 'red' });
  });

  it('a test over a real alert, then the real one resumes after the test ends', async () => {
    up.state.alerts = withOblast({ [KHARKIV]: 'Y' });
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    await svc.setTest(orgs.a, 'red', { actor: 'x' });
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', source: 'test' });
    now += 30_000;
    await svc.runCycle(); // real data keeps flowing under the test
    expect((await alertOf(orgs.a)).source).toBe('test');
    await svc.setTest(orgs.a, null, { actor: 'x' });
    expect(await alertOf(orgs.a)).toMatchObject({
      level: 'yellow',
      source: 'api',
      clearedAt: null,
    });
  });

  it('works without a token and for an organization with no region configured', async () => {
    await setSettings(orgs.c, {});
    make({ client: null });
    await svc.start();
    await svc.setTest(orgs.c, 'yellow', { actor: 'x' });
    expect(await alertOf(orgs.c)).toMatchObject({
      level: 'yellow',
      source: 'test',
      data: true,
      // the demo map of the test mode; no clinic oblast to mark
      map: expect.stringMatching(/^U[RYN]{17}U[RYN]{8}$/),
    });
  });
});

describe('journal order', () => {
  beforeEach(async () => {
    await setSettings(orgs.a, { oblast: KHARKIV });
    await setSettings(orgs.b, { oblast: KHARKIV });
  });

  /** A journal whose FIRST write hangs until released, then succeeds or fails. */
  function slowFirstJournal() {
    const written: string[] = [];
    let release!: (fail?: boolean) => void;
    const gate = new Promise<boolean | undefined>((r) => (release = r));
    let calls = 0;
    const audit = {
      write: async (e: { organizationId: string; action: string }) => {
        if (calls++ === 0 && (await gate)) throw new Error('journal down');
        written.push(`${e.organizationId === orgs.a ? 'a' : 'b'}:${e.action}`);
      },
    };
    return { audit, written, release };
  }
  const settle = () => new Promise<void>((r) => setImmediate(r));

  it('keeps the event order of one organization and does not hold back another', async () => {
    const j = slowFirstJournal();
    make({ audit: j.audit });
    await svc.start({ loop: false });
    await svc.setTest(orgs.a, 'red', { actor: 'x' });
    await svc.setTest(orgs.a, null, { actor: 'x' });
    await svc.setTest(orgs.b, 'red', { actor: 'x' });
    // the boards do not wait for the journal
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'none' });
    await settle();
    expect(j.written).toEqual(['b:alert_start']);
    let stopped = false;
    const stopping = svc.stop().then(() => (stopped = true));
    await settle();
    expect(stopped).toBe(false);
    j.release();
    await stopping;
    expect(j.written).toEqual(['b:alert_start', 'a:alert_start', 'a:alert_end']);
  });

  it('a failed write does not break the order chain', async () => {
    const j = slowFirstJournal();
    make({ audit: j.audit });
    await svc.start({ loop: false });
    await svc.setTest(orgs.a, 'red', { actor: 'x' });
    await svc.setTest(orgs.a, null, { actor: 'x' });
    j.release(true);
    await svc.idle();
    await svc.setTest(orgs.a, 'yellow', { actor: 'x' });
    await svc.idle();
    expect(j.written).toEqual(['a:alert_end', 'a:alert_start']);
  });
});

describe('settings changes (6.2 calls reload after its commit)', () => {
  it('reload() re-reads one organization, recomputes and notifies only when the block changed', async () => {
    await setSettings(orgs.a, { oblast: KHARKIV, siren: true });
    up.state.alerts = withOblast({ [KHARKIV]: 'R', [LVIV]: 'Y' });
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    expect((await alertOf(orgs.a)).level).toBe('red');
    touched = [];
    await svc.reload(orgs.a);
    expect(touched).toEqual([]);
    await setSettings(orgs.a, { oblast: LVIV, siren: false });
    await svc.reload(orgs.a);
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'yellow', oblast: LVIV, siren: false });
    expect(touched).toEqual([orgs.a]);
    await svc.idle();
    const rows = await audit(orgs.a);
    expect(rows.at(-1)!.action).toBe('alert_change');
  });

  it('the next cycle also picks up a settings change nobody announced', async () => {
    await setSettings(orgs.a, { oblast: KHARKIV });
    up.state.alerts = withOblast({ [KHARKIV]: 'R', [LVIV]: 'Y' });
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    await setSettings(orgs.a, { oblast: LVIV });
    now += 30_000;
    await svc.runCycle();
    expect((await alertOf(orgs.a)).level).toBe('yellow');
  });

  it('an organization that is soft-deleted is dropped', async () => {
    await setSettings(orgs.b, { oblast: KHARKIV });
    up.state.alerts = withOblast({ [KHARKIV]: 'R' });
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    expect(svc.peek(orgs.b)).not.toBeNull();
    await db.organization.update({ where: { id: orgs.b }, data: { deletedAt: new Date() } });
    try {
      now += 30_000;
      await svc.runCycle();
      expect(svc.peek(orgs.b)).toBeNull();
    } finally {
      await db.organization.update({ where: { id: orgs.b }, data: { deletedAt: null } });
    }
  });
});

describe('the loop', () => {
  it('start() with a token runs a loop; stop() ends it', async () => {
    await setSettings(orgs.a, { oblast: KHARKIV });
    make();
    await svc.start({ firstDelayMs: 10_000_000 });
    expect(svc.loopRunning()).toBe(true);
    await svc.stop();
    expect(svc.loopRunning()).toBe(false);
  });
});

describe('6.2 hardening: scoped status, stale data, coalesced map touches', () => {
  const RED = { oblast: KHARKIV, regionId: '', partialAsYellow: true, siren: true };

  it('statusFor shows the shared service health only to organizations that use it', async () => {
    await setSettings(orgs.a, RED);
    await setSettings(orgs.b, { ...RED, oblast: null });
    up.state.mode = 'server_error';
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    expect(await svc.statusFor(orgs.a)).toMatchObject({
      status: 'degraded',
      consecutiveErrors: 1,
      lastError: { kind: 'upstream', httpStatus: 500 },
      effectiveIntervalSec: 30,
    });
  });

  it('statusFor reports the unknown region ids and ignored alert types of the last answer', async () => {
    await setSettings(orgs.a, RED);
    up.state.alerts = [
      alertEntry('99999', 'Red', { regionType: 'District' }),
      alertEntry('22', 'Red', { type: 'URBAN_FIGHTS' }),
    ];
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    const st = await svc.statusFor(orgs.a);
    expect(st).toMatchObject({
      status: 'ok',
      unknownRegions: 1,
      ignoredTypes: { URBAN_FIGHTS: 1 },
      snapshotAgeSec: 0,
    });
    expect(logs.join('\n')).toContain('99999'); // once per id
    now += 30_000;
    await svc.runCycle();
    expect(logs.filter((l) => l.includes('99999')).length).toBe(1);
  });

  it('an hours-old oblast snapshot is not data: no old red after the organization is configured later', async () => {
    up.state.alerts = withOblast({ [KHARKIV]: 'R' });
    await setSettings(orgs.b, { ...RED, oblast: LVIV });
    make();
    await svc.start({ loop: false });
    await svc.runCycle(); // snapshot taken (b is active)
    await setSettings(orgs.b, { ...RED, oblast: null });
    await svc.runCycle(); // nobody active: no requests, the snapshot ages
    now += 3 * 3_600_000;
    await setSettings(orgs.a, RED);
    await svc.reload(orgs.a);
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'none', data: false, map: null });
  });

  it('a map change elsewhere is coalesced: one touch per organization per minute, own changes at once', async () => {
    await setSettings(orgs.a, RED);
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    touched = [];
    up.state.alerts = withOblast({ [LVIV]: 'R' }); // not a's oblast: only the map changes
    now += 30_000;
    await svc.runCycle();
    expect(touched).toEqual([]);
    up.state.alerts = withOblast({ [LVIV]: 'R', [KYIV_OBLAST]: 'R' });
    now += 31_000; // 61 s after the last touch
    await svc.runCycle();
    expect(touched).toEqual([orgs.a]);
    expect((await alertOf(orgs.a)).map).toBe(mapOf({ [LVIV]: 'R', [KYIV_OBLAST]: 'R' }));
    touched = [];
    up.state.alerts = withOblast({ [KHARKIV]: 'R' }); // its own oblast: at once
    now += 30_000;
    await svc.runCycle();
    expect(touched).toEqual([orgs.a]);
  });

  it('one organization failing to evaluate does not stop the others', async () => {
    await setSettings(orgs.a, RED);
    await setSettings(orgs.b, { ...RED, oblast: LVIV });
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    up.state.alerts = withOblast({ [KHARKIV]: 'R', [LVIV]: 'R' });
    now += 30_000;
    const orig = JSON.stringify;
    let thrown = false;
    const spy = vi.spyOn(JSON, 'stringify').mockImplementation((...a: Parameters<typeof orig>) => {
      const v = a[0] as { oblast?: number } | undefined;
      if (!thrown && v && typeof v === 'object' && v.oblast === KHARKIV && 'siren' in v) {
        thrown = true;
        throw new Error('boom');
      }
      return orig(...a);
    });
    try {
      await svc.runCycle();
    } finally {
      spy.mockRestore();
    }
    expect(thrown).toBe(true);
    expect((await alertOf(orgs.b)).level).toBe('red');
  });

  it('ensure() racing loadConfigs keeps one entry (no duplicate alert_start, test state kept)', async () => {
    await setSettings(orgs.a, RED);
    make();
    const first = svc.playerAlert(orgs.a); // starts loading
    await svc.setTest(orgs.a, 'red', { actor: 'admin' });
    await first;
    await svc.start({ loop: false });
    expect((await alertOf(orgs.a)).source).toBe('test');
    await svc.idle();
    const rows = (await audit(orgs.a)).filter((r) => r.action === 'alert_start');
    expect(rows).toHaveLength(1);
  });

  it('parallel runCycle() calls make one upstream request; start() twice makes one loop', async () => {
    await setSettings(orgs.a, RED);
    make();
    await svc.start({ loop: false });
    await Promise.all([svc.runCycle(), svc.runCycle(), svc.runCycle()]);
    expect(up.requests.filter((r) => r.path === '/api/v3/alerts').length).toBe(1);
  });

  it('statusFor of an organization without a region shows nothing of the other organizations', async () => {
    await setSettings(orgs.a, RED);
    await setSettings(orgs.b, { ...RED, oblast: null });
    up.state.mode = 'server_error';
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    expect((await svc.statusFor(orgs.a)).consecutiveErrors).toBe(1);
    expect(await svc.statusFor(orgs.b)).toMatchObject({
      status: 'idle',
      hasData: false,
      consecutiveErrors: 0,
      lastError: null,
      lastSuccessAt: null,
      nextAttemptAt: null,
      effectiveIntervalSec: null,
      snapshotAgeSec: null,
    });
  });

  it('a cycle that read the settings before a reload does not overwrite the newer settings', async () => {
    await setSettings(orgs.a, { ...RED, oblast: KHARKIV });
    make();
    await svc.start({ loop: false });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const orig = db.organization.findMany.bind(db.organization);
    const spy = vi.spyOn(db.organization, 'findMany').mockImplementationOnce(((...a: never[]) =>
      (orig as (...x: never[]) => Promise<unknown>)(...a).then(async (rows) => {
        await gate; // the query has read the OLD settings; the commit and reload happen now
        return rows;
      })) as never);
    const cycle = svc.runCycle();
    await new Promise((r) => setTimeout(r, 50));
    await setSettings(orgs.a, { ...RED, oblast: LVIV });
    await svc.reload(orgs.a);
    release();
    await cycle;
    spy.mockRestore();
    expect((await alertOf(orgs.a)).oblast).toBe(LVIV);
  });
});

describe('test mode: expiry and precedence (6.6)', () => {
  const RED = { oblast: KHARKIV, regionId: '', partialAsYellow: true, siren: true };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('a test alert ends by itself: journaled as test_expired by the system, the boards are told', async () => {
    await setSettings(orgs.a, RED);
    make({ testMaxMs: 120 });
    await svc.start({ loop: false });
    await svc.setTest(orgs.a, 'red', { actor: 'admin1', userId: undefined });
    expect((await svc.statusFor(orgs.a)).testActiveUntil).toBe(new Date(T0 + 120).toISOString());
    touched = [];
    await sleep(300);
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'none', source: 'api' });
    expect((await alertOf(orgs.a)).clearedAt).not.toBeNull();
    expect(touched).toEqual([orgs.a]);
    expect((await svc.statusFor(orgs.a)).testActiveUntil).toBeNull();
    await svc.idle();
    const rows = (await audit(orgs.a)).filter((r) => r.entity === 'alert');
    expect(rows.map((r) => r.action)).toEqual(['alert_start', 'alert_end']);
    expect(rows[1]).toMatchObject({ actor: 'system' });
    expect(rows[1]!.details).toMatchObject({ source: 'test', reason: 'test_expired' });
  });

  it('a cycle after the deadline also ends it (a clock jump, a slow timer)', async () => {
    await setSettings(orgs.a, RED);
    make({ testMaxMs: 60_000 });
    await svc.start({ loop: false });
    await svc.setTest(orgs.a, 'yellow', { actor: 'admin1' });
    now += 61_000;
    await svc.runCycle();
    expect((await alertOf(orgs.a)).level).toBe('none');
    await svc.stop();
  });

  it('a new test replaces the timer: the old deadline does not end the new test', async () => {
    await setSettings(orgs.a, RED);
    make({ testMaxMs: 150 });
    await svc.start({ loop: false });
    await svc.setTest(orgs.a, 'yellow', { actor: 'admin1' });
    await sleep(80);
    await svc.setTest(orgs.a, 'red', { actor: 'admin1' });
    await sleep(120); // the first deadline has passed, the second has not
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', source: 'test' });
    await svc.stop(); // timers are cleared
  });

  it('precedence: the more severe wins; a test never LOWERS a real alert', async () => {
    await setSettings(orgs.a, RED);
    up.state.alerts = withOblast({ [KHARKIV]: 'R' });
    make();
    await svc.start({ loop: false });
    await svc.setTest(orgs.a, 'yellow', { actor: 'admin1' });
    await svc.runCycle(); // the real red arrives while a yellow test runs
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', source: 'api' });
    await svc.setTest(orgs.a, 'red', { actor: 'admin1' });
    // equal severity: the real alert is shown as real (no "ТЕСТ" mark over a real red)
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', source: 'api' });
    await svc.setTest(orgs.a, null, { actor: 'admin1' });
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', source: 'api' });
    await svc.idle();
    const starts = (await audit(orgs.a)).filter((r) => r.action === 'alert_start');
    expect(starts).toHaveLength(1); // the real one, journaled once
    await svc.stop();
  });

  it('a stronger test shows over a weaker real alert, which resumes after it', async () => {
    await setSettings(orgs.a, RED);
    up.state.alerts = withOblast({ [KHARKIV]: 'Y' });
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'yellow', source: 'api' });
    await svc.setTest(orgs.a, 'red', { actor: 'admin1' });
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', source: 'test' });
    await svc.setTest(orgs.a, null, { actor: 'admin1' });
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'yellow', source: 'api' });
    await svc.stop();
  });

  it('the deadline belongs to the chain: a repeat or a level change never extends it', async () => {
    await setSettings(orgs.a, RED);
    make({ testMaxMs: 600_000 });
    await svc.start({ loop: false });
    await svc.setTest(orgs.a, 'yellow', { actor: 'admin1' });
    const first = (await svc.statusFor(orgs.a)).testActiveUntil;
    expect(first).toBe(new Date(T0 + 600_000).toISOString());
    now += 120_000;
    await svc.setTest(orgs.a, 'yellow', { actor: 'admin1' }); // the same level again
    expect((await svc.statusFor(orgs.a)).testActiveUntil).toBe(first);
    await svc.setTest(orgs.a, 'red', { actor: 'admin1' }); // a different level
    expect((await svc.statusFor(orgs.a)).testActiveUntil).toBe(first);
    await svc.idle();
    const rows = (await audit(orgs.a)).filter((r) => r.entity === 'alert');
    expect(rows.map((r) => r.action)).toEqual(['alert_start', 'alert_change']); // the repeat is silent
    // after the end a new chain starts with a fresh deadline
    await svc.setTest(orgs.a, null, { actor: 'admin1' });
    await svc.setTest(orgs.a, 'red', { actor: 'admin1' });
    expect((await svc.statusFor(orgs.a)).testActiveUntil).toBe(
      new Date(T0 + 120_000 + 600_000).toISOString(),
    );
    await svc.stop();
  });

  it('a real alert that begins and ends under a stronger test is still journaled (hiddenByTest)', async () => {
    await setSettings(orgs.a, RED);
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    await svc.setTest(orgs.a, 'red', { actor: 'admin1' });
    up.state.alerts = withOblast({ [KHARKIV]: 'Y' });
    now += 30_000;
    await svc.runCycle(); // a real yellow begins, hidden under the red test
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', source: 'test' });
    up.state.alerts = QUIET;
    now += 30_000;
    await svc.runCycle(); // and ends, still hidden
    now += 30_000;
    await svc.runCycle(); // confirmed by the second quiet poll
    await svc.idle();
    const rows = (await audit(orgs.a)).filter((r) => r.entity === 'alert');
    const hidden = rows.filter((r) => (r.details as { hiddenByTest?: boolean }).hiddenByTest);
    expect(hidden.map((r) => r.action)).toEqual(['alert_start', 'alert_end']);
    expect(hidden[0]!.details).toMatchObject({ source: 'api', level: 'yellow', from: 'none' });
    await svc.stop();
  });

  it('a client call that never returns cannot freeze the cycle (hard cap), the failure counts', async () => {
    await setSettings(orgs.a, RED);
    const hang = { alerts: () => new Promise<never>(() => undefined) };
    make({ client: hang as never, requestDeadlineMs: 80 });
    await svc.start({ loop: false });
    const done = await Promise.race([
      svc.runCycle().then(() => 'done'),
      new Promise((r) => setTimeout(() => r('HUNG'), 2000)),
    ]);
    expect(done).toBe('done');
    expect(svc.health()).toMatchObject({ consecutiveErrors: 1, lastError: { kind: 'timeout' } });
    // the next cycle runs again (the poller is not stuck behind the dead call)
    await svc.runCycle();
    expect(svc.health().consecutiveErrors).toBe(2);
  });
});

describe('end of an alert, rate limits and snapshot age (security audit of U.1-U.7)', () => {
  const kharkiv = { oblast: KHARKIV, partialAsYellow: true, siren: true };
  const cycle = async () => {
    now += 30_000;
    await svc.runCycle();
  };
  const actions = async () => {
    await svc.idle();
    return (await audit(orgs.a)).map((r) => r.action);
  };
  async function redThen() {
    await setSettings(orgs.a, kharkiv);
    up.state.alerts = withOblast({ [KHARKIV]: 'R' });
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    return (await alertOf(orgs.a)).since;
  }

  it('a real alert ends only after 2 successive successful polls without it', async () => {
    const since = await redThen();
    up.state.alerts = QUIET;
    await cycle();
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', since });
    // it is back: still the same alert, and the count of quiet polls starts again
    up.state.alerts = withOblast({ [KHARKIV]: 'R' });
    await cycle();
    up.state.alerts = QUIET;
    await cycle();
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', since });
    expect(await actions()).toEqual(['alert_start']);
    await cycle();
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'none', data: true });
    expect((await alertOf(orgs.a)).clearedAt).not.toBeNull();
    expect(await actions()).toEqual(['alert_start', 'alert_end']);
  });

  it.each([
    ['two 429 answers', 'too_many', 2],
    ['three server errors', 'drop', 3],
  ] as const)(
    '%s between the quiet polls do not forget the first all-clear',
    async (_n, mode, errors) => {
      const since = await redThen();
      const step = async (m: 'ok' | typeof mode) => {
        up.state.mode = m;
        now += 60_000;
        await svc.runCycle();
      };
      up.state.alerts = QUIET;
      await step('ok');
      for (let i = 0; i < errors; i++) await step(mode);
      expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', data: false, since });
      // an answer that has the alert again starts the count anew
      up.state.alerts = withOblast({ [KHARKIV]: 'R' });
      await step('ok');
      up.state.alerts = QUIET;
      await step('ok');
      expect((await alertOf(orgs.a)).level).toBe('red');
      // errors again, then the second quiet answer ends it
      for (let i = 0; i < errors; i++) await step(mode);
      await step('ok');
      expect(await alertOf(orgs.a)).toMatchObject({ level: 'none', data: true });
      expect(await actions()).toEqual(['alert_start', 'alert_end']);
    },
  );

  it('a change of level and a settings change are immediate', async () => {
    await redThen();
    up.state.alerts = withOblast({ [KHARKIV]: 'Y' });
    await cycle();
    expect((await alertOf(orgs.a)).level).toBe('yellow');
    await setSettings(orgs.a, { ...kharkiv, oblast: LVIV });
    await svc.reload(orgs.a);
    expect((await alertOf(orgs.a)).level).toBe('none');
  });

  it('the second 429 in a row ends "data": no map, a running alert stays, a quiet board says no data', async () => {
    await redThen();
    await setSettings(orgs.b, { ...kharkiv, oblast: LVIV });
    await cycle();
    up.state.mode = 'too_many';
    await cycle();
    expect(await alertOf(orgs.b)).toMatchObject({ level: 'none', data: true });
    await cycle();
    expect(await alertOf(orgs.b)).toMatchObject({ level: 'none', data: false, map: null });
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', data: false, map: null });
    expect(svc.health()).toMatchObject({ status: 'no_data', hasData: false });
  });

  it('the data expires about 3 intervals after the last success, even between polls', async () => {
    await setSettings(orgs.a, kharkiv);
    make();
    await svc.start({ loop: false });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      svc.ingest({ alerts: [], entries: 0 }, 'poll');
      expect(svc.peek(orgs.a)).toMatchObject({ data: true });
      touched = [];
      now += 179_000;
      vi.advanceTimersByTime(179_000);
      expect(svc.peek(orgs.a)).toMatchObject({ data: true });
      now += 2_000;
      vi.advanceTimersByTime(2_000);
      expect(svc.peek(orgs.a)).toMatchObject({ data: false, map: null });
      expect(touched).toEqual([orgs.a]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('an organization without a region does not switch polling off for the others (ensure)', async () => {
    await setSettings(orgs.a, kharkiv);
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    await svc.playerAlert(orgs.b); // first seen now, nothing configured
    expect(svc.health().status).toBe('ok');
  });

  it('whole-oblast promotion can be switched off', async () => {
    await setSettings(orgs.a, { ...kharkiv, partialAsYellow: false });
    const oblast = ALERT_OBLAST_REGION_IDS[KHARKIV]!;
    up.state.alerts = REGIONS.children(oblast)
      .filter((c) => REGIONS.get(c)?.type === 'District')
      .map((d) => alertEntry(d, 'Red', { regionType: 'District' }));
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    expect((await alertOf(orgs.a)).level).toBe('red');
    await svc.stop();
    make({ promoteOblast: false });
    await svc.start({ loop: false });
    now += 60_000;
    await svc.runCycle();
    expect((await alertOf(orgs.a)).level).toBe('none');
  });
});

describe('a new key of the provider (СА-12, ADR 0048)', () => {
  it('clears the failure state and polls at once, instead of waiting for the slow retry', async () => {
    await setSettings(orgs.a, {
      oblast: KHARKIV,
      regionId: '',
      partialAsYellow: true,
      siren: true,
    });
    up.state.alerts = withOblast({ [KHARKIV]: 'R' });
    let token = 'wrong-token-0123456789';
    make({
      client: () => createAlertsClient({ baseUrl: up.url, token, deadlineMs: 300 }),
    });
    await svc.start({ firstDelayMs: 600_000 });
    expect(svc.loopRunning()).toBe(true);
    const delay = await svc.runCycle();
    expect(svc.health()).toMatchObject({ status: 'no_data', consecutiveErrors: 1 });
    expect(delay).toBeGreaterThan(0);
    expect(svc.health().nextAttemptAt).not.toBeNull();
    const before = up.requests.length;

    token = up.state.token;
    svc.tokenChanged();
    await svc.runCycle();
    expect(up.requests.length).toBe(before + 1);
    expect(up.requests.at(-1)?.authorization).toBe(up.state.token);
    expect(svc.health()).toMatchObject({ status: 'ok', consecutiveErrors: 0, lastError: null });
    expect((await alertOf(orgs.a)).level).toBe('red');
  });

  it('does nothing before the loop has started', async () => {
    make();
    svc.tokenChanged();
    expect(up.requests).toHaveLength(0);
    expect(svc.loopRunning()).toBe(false);
  });
});

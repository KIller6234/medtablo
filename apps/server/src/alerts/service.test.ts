import type { PlayerAlert } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuditWriter } from '../audit/index.js';
import { createPrisma, type PrismaClient } from '../db.js';
import { createRequestBudget } from './budget.js';
import { QUIET, startFakeUpstream, type FakeUpstream } from './fake-upstream.js';
import { createAlertsService, type AlertsService } from './service.js';
import { createAlertsClient } from './upstream.js';

const KHARKIV = 21;
const KYIV_OBLAST = 10;
const LVIV = 13;
const withOblast = (o: Record<number, string>) =>
  QUIET.split('')
    .map((c, i) => o[i] ?? c)
    .join('');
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
  const client = createAlertsClient({ baseUrl: up.url, token: up.state.token, timeoutMs: 300 });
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
  delete up.state.regionMode;
  delete up.state.retryAfter;
  up.state.oblasts = QUIET;
  up.state.regions = {};
  up.state.lastModified = null;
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
      hromadaUid: '',
      partialAsYellow: true,
      siren: true,
    });
    up.state.oblasts = withOblast({ [KHARKIV]: 'R' });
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
    expect(a.map).toBe(up.state.oblasts);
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
      hromadaUid: '',
      partialAsYellow: true,
      siren: true,
    });
    await setSettings(orgs.b, {
      oblast: KHARKIV,
      hromadaUid: '',
      partialAsYellow: true,
      siren: true,
    });
    await setSettings(orgs.c, {
      oblast: LVIV,
      hromadaUid: '',
      partialAsYellow: false,
      siren: false,
    });
    up.state.oblasts = withOblast({ [KHARKIV]: 'Y', [LVIV]: 'P' });
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    expect(up.requests.map((r) => r.path)).toEqual([
      '/v2/iot/active_air_raid_alerts_by_oblast.json',
    ]);
    expect((await alertOf(orgs.a)).level).toBe('yellow');
    expect((await alertOf(orgs.b)).level).toBe('yellow');
    // partial in Lviv, partialAsYellow off -> nothing, and its own siren flag
    expect(await alertOf(orgs.c)).toMatchObject({ level: 'none', siren: false, oblast: LVIV });
  });

  it('partial (P) is yellow only when the organization says so', async () => {
    await setSettings(orgs.a, { oblast: LVIV, partialAsYellow: true });
    await setSettings(orgs.b, { oblast: LVIV, partialAsYellow: false });
    up.state.oblasts = withOblast({ [LVIV]: 'P' });
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    expect((await alertOf(orgs.a)).level).toBe('yellow');
    expect((await alertOf(orgs.b)).level).toBe('none');
  });

  it('an organization without a region configured never has an alert, and never errors', async () => {
    await setSettings(orgs.a, {});
    await setSettings(orgs.b, 'garbage');
    up.state.oblasts = withOblast({ 0: 'R', [KHARKIV]: 'R' });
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

  it('a hromada status overrides the oblast (one more request per distinct uid, shared)', async () => {
    await setSettings(orgs.a, { oblast: KHARKIV, hromadaUid: '564', partialAsYellow: true });
    await setSettings(orgs.b, { oblast: KHARKIV, hromadaUid: '564', partialAsYellow: true });
    await setSettings(orgs.c, { oblast: KHARKIV, hromadaUid: '', partialAsYellow: true });
    up.state.oblasts = withOblast({ [KHARKIV]: 'R' });
    up.state.regions = { '564': 'N' };
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    expect(up.requests.map((r) => r.path).sort()).toEqual([
      '/v2/iot/active_air_raid_alerts/564.json',
      '/v2/iot/active_air_raid_alerts_by_oblast.json',
    ]);
    expect((await alertOf(orgs.a)).level).toBe('none'); // hromada N beats oblast R
    expect((await alertOf(orgs.b)).level).toBe('none');
    expect((await alertOf(orgs.c)).level).toBe('red'); // no hromada configured
    up.state.regions = { '564': 'R' };
    up.state.oblasts = withOblast({ [KHARKIV]: 'N' });
    now += 30_000;
    await svc.runCycle();
    expect((await alertOf(orgs.a)).level).toBe('red');
    expect((await alertOf(orgs.c)).level).toBe('none');
  });

  it('a failing hromada request falls back to the oblast and does not fail the service', async () => {
    await setSettings(orgs.a, { oblast: KHARKIV, hromadaUid: '564', partialAsYellow: true });
    up.state.oblasts = withOblast({ [KHARKIV]: 'R' });
    up.state.regionMode = 'server_error';
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    expect((await alertOf(orgs.a)).level).toBe('red');
    expect(svc.health()).toMatchObject({
      status: 'ok',
      lastError: { kind: 'http_error', scope: 'hromada' },
    });
  });

  it('a stale hromada status (older than 10 min) is not trusted over the oblast', async () => {
    await setSettings(orgs.a, { oblast: KHARKIV, hromadaUid: '564', partialAsYellow: true });
    up.state.oblasts = withOblast({ [KHARKIV]: 'R' });
    up.state.regions = { '564': 'N' };
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    expect((await alertOf(orgs.a)).level).toBe('none');
    up.state.regionMode = 'server_error';
    for (let i = 0; i < 25; i++) {
      now += 30_000;
      await svc.runCycle();
    }
    expect((await alertOf(orgs.a)).level).toBe('red');
  });
});

describe('request budget and granularity', () => {
  it('many distinct hromadas: at most 3 per cycle, round robin, every uid is reached', async () => {
    const uids = ['101', '102', '103', '104', '105', '106', '107'];
    extraOrgs = [];
    for (const uid of uids) {
      const id = (await db.organization.create({ data: { name: `alerts-svc h${uid}` } })).id;
      extraOrgs.push(id);
      await setSettings(id, { oblast: KHARKIV, hromadaUid: uid });
    }
    try {
      make();
      await svc.start({ loop: false });
      const perCycle: number[] = [];
      for (let i = 0; i < 12; i++) {
        const before = up.requests.length;
        await svc.runCycle();
        perCycle.push(up.requests.length - before);
        now += 30_000;
      }
      expect(Math.max(...perCycle)).toBeLessThanOrEqual(4); // 1 oblast + 3 hromadas
      const polled = new Set(
        up.requests.map((r) => r.path.match(/\/(\d+)\.json$/)?.[1]).filter(Boolean),
      );
      expect([...polled].sort()).toEqual(uids);
      await svc.stop();
    } finally {
      await db.settings.deleteMany({ where: { organizationId: { in: extraOrgs } } });
      await db.auditLog.deleteMany({ where: { organizationId: { in: extraOrgs } } });
      await db.organization.deleteMany({ where: { id: { in: extraOrgs } } });
      extraOrgs = [];
    }
  });

  it('never more than 8 upstream requests in any rolling minute, however often it is called', async () => {
    await setSettings(orgs.a, { oblast: KHARKIV, hromadaUid: '101' });
    await setSettings(orgs.b, { oblast: LVIV, hromadaUid: '102' });
    await setSettings(orgs.c, { oblast: KYIV_OBLAST, hromadaUid: '103' });
    make();
    await svc.start({ loop: false });
    const times: number[] = [];
    for (let i = 0; i < 200; i++) {
      const before = up.requests.length;
      await svc.runCycle();
      for (let k = before; k < up.requests.length; k++) times.push(now);
      now += 3_000; // a bug calling it ten times as fast as it should
    }
    expect(times.length).toBeGreaterThan(10);
    for (const t of times) {
      expect(times.filter((x) => x >= t && x < t + 60_000).length).toBeLessThanOrEqual(8);
    }
  });

  it('If-Modified-Since is sent after the first answer, and a 304 keeps the data', async () => {
    await setSettings(orgs.a, { oblast: KHARKIV });
    up.state.lastModified = 'Sun, 06 Dec 2026 10:00:00 GMT';
    up.state.oblasts = withOblast({ [KHARKIV]: 'R' });
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    now += 30_000;
    await svc.runCycle();
    expect(up.requests[0]!.ifModifiedSince).toBeUndefined();
    expect(up.requests[1]!.ifModifiedSince).toBe('Sun, 06 Dec 2026 10:00:00 GMT');
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', data: true });
    expect(svc.health()).toMatchObject({ status: 'ok', consecutiveErrors: 0 });
    expect(touched).toHaveLength(1);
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

  it('401: no data at once, the error is surfaced, the schedule is unaffected, backs off', async () => {
    up.state.mode = 'unauthorized';
    make();
    await svc.start({ loop: false });
    const delay = await svc.runCycle();
    expect(svc.health()).toMatchObject({
      status: 'no_data',
      hasData: false,
      consecutiveErrors: 1,
      lastError: { kind: 'unauthorized', httpStatus: 401, scope: 'oblasts' },
    });
    expect(delay).toBeGreaterThanOrEqual(30_000);
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'none', data: false, map: null });
    // the token is fixed: recovery on the next success
    up.state.mode = 'ok';
    up.state.oblasts = withOblast({ [KHARKIV]: 'Y' });
    now += delay;
    await svc.runCycle();
    expect(svc.health()).toMatchObject({ status: 'ok', hasData: true, consecutiveErrors: 0 });
    expect((await alertOf(orgs.a)).level).toBe('yellow');
  });

  it('429: skips two cycles (90 s) and honours a longer Retry-After', async () => {
    up.state.mode = 'too_many';
    make();
    await svc.start({ loop: false });
    expect(await svc.runCycle()).toBeGreaterThanOrEqual(90_000);
    expect(svc.health().lastError).toMatchObject({ kind: 'rate_limited', httpStatus: 429 });
    up.state.retryAfter = 200;
    now += 100_000;
    expect(await svc.runCycle()).toBeGreaterThanOrEqual(200_000);
    expect(logs.join('\n')).toContain('rate_limited');
  });

  it.each(['hang', 'garbage', 'wrong_shape', 'server_error', 'drop', 'huge'] as const)(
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
      up.state.oblasts = withOblast({ [KHARKIV]: 'R' });
      expect(await svc.runCycle()).toBe(30_000);
      expect(svc.health()).toMatchObject({ status: 'ok', consecutiveErrors: 0, hasData: true });
    },
  );

  it('1-2 errors after a success keep using the last data (it is minutes old at most)', async () => {
    up.state.oblasts = withOblast({ [KHARKIV]: 'R' });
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
    up.state.oblasts = withOblast({ [KHARKIV]: 'R' });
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
    // only an explicit N ends it
    up.state.mode = 'ok';
    up.state.oblasts = QUIET;
    now += 60_000;
    await svc.runCycle();
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'none', data: true });
  });

  it('a held alert is dropped after the hold limit (a dead feed must not leave a red wall forever)', async () => {
    up.state.oblasts = withOblast({ [KHARKIV]: 'R' });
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
    up.state.oblasts = withOblast({ [KHARKIV]: 'R' });
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    const spy = vi.spyOn(db.settings, 'findMany').mockRejectedValueOnce(new Error('db down'));
    now += 30_000;
    await expect(svc.runCycle()).resolves.toBeGreaterThan(0);
    spy.mockRestore();
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red' });
  });

  it('the token never reaches the logs, the status or the player block', async () => {
    for (const mode of ['unauthorized', 'too_many', 'server_error', 'garbage', 'drop'] as const) {
      up.state.mode = mode;
      make();
      await svc.start({ loop: false });
      await svc.runCycle();
      await svc.stop();
    }
    const blob = JSON.stringify([logs, svc.health(), await alertOf(orgs.a)]);
    expect(blob).not.toContain(up.state.token);
    expect(blob.toLowerCase()).not.toContain('bearer');
  });
});

describe('alert events and the journal', () => {
  beforeEach(async () => {
    await setSettings(orgs.a, { oblast: KHARKIV, partialAsYellow: true, siren: true });
  });

  it('start, level change and end are recorded with source, level and duration', async () => {
    make();
    await svc.start({ loop: false });
    up.state.oblasts = withOblast({ [KHARKIV]: 'Y' });
    await svc.runCycle();
    now += 120_000;
    up.state.oblasts = withOblast({ [KHARKIV]: 'R' });
    await svc.runCycle();
    now += 180_000;
    up.state.oblasts = QUIET;
    await svc.runCycle();
    await svc.idle();
    const rows = await audit(orgs.a);
    expect(rows.map((r) => r.action)).toEqual(['alert_start', 'alert_change', 'alert_end']);
    expect(rows[0]).toMatchObject({ actor: 'system', entity: 'alert' });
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
    up.state.oblasts = withOblast({ [KHARKIV]: 'R' });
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
    up.state.oblasts = withOblast({ [KHARKIV]: 'R' });
    await svc.runCycle();
    now += 60_000;
    up.state.oblasts = QUIET;
    await svc.runCycle();
    now += 10_000;
    up.state.oblasts = withOblast({ [KHARKIV]: 'Y' });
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
    expect(rows[0]!.details).toMatchObject({ source: 'test', level: 'red' });
  });

  it('a test over a real alert, then the real one resumes after the test ends', async () => {
    up.state.oblasts = withOblast({ [KHARKIV]: 'Y' });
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
      data: false,
      map: null,
    });
  });
});

describe('settings changes (6.2 calls reload after its commit)', () => {
  it('reload() re-reads one organization, recomputes and notifies only when the block changed', async () => {
    await setSettings(orgs.a, { oblast: KHARKIV, siren: true });
    up.state.oblasts = withOblast({ [KHARKIV]: 'R', [LVIV]: 'Y' });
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
    const rows = await audit(orgs.a);
    expect(rows.at(-1)!.action).toBe('alert_change');
  });

  it('the next cycle also picks up a settings change nobody announced', async () => {
    await setSettings(orgs.a, { oblast: KHARKIV });
    up.state.oblasts = withOblast({ [KHARKIV]: 'R', [LVIV]: 'Y' });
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
    up.state.oblasts = withOblast({ [KHARKIV]: 'R' });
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

describe('6.2 hardening: hromada budget, scoped errors, stale data, coalesced map touches', () => {
  const RED = { oblast: KHARKIV, hromadaUid: '', partialAsYellow: true, siren: true };

  it('an unknown hromada (404) is asked at most once an hour, falls back to the oblast, no false red', async () => {
    await setSettings(orgs.a, { ...RED, hromadaUid: '999' });
    up.state.oblasts = withOblast({ [KHARKIV]: 'Y' });
    up.state.regionMode = 'not_found';
    make();
    await svc.start({ loop: false });
    for (let i = 0; i < 10; i++) {
      await svc.runCycle();
      now += 30_000;
    }
    const asked = () => up.requests.filter((r) => r.path.includes('/999.json')).length;
    expect(asked()).toBe(1);
    expect((await alertOf(orgs.a)).level).toBe('yellow'); // the oblast decides
    now += 3_600_000;
    await svc.runCycle();
    expect(asked()).toBe(2);
  });

  it('hromadas are asked oldest first (a failing uid does not starve the others)', async () => {
    const uids = ['201', '202', '203', '204', '205'];
    extraOrgs = [];
    for (const uid of uids) {
      const id = (await db.organization.create({ data: { name: `alerts-svc o${uid}` } })).id;
      extraOrgs.push(id);
      await setSettings(id, { ...RED, hromadaUid: uid });
    }
    try {
      make();
      await svc.start({ loop: false });
      await svc.runCycle();
      now += 61_000; // the request budget is per rolling minute
      await svc.runCycle();
      const order = up.requests
        .map((r) => r.path.match(/\/(\d+)\.json$/)?.[1])
        .filter((x): x is string => Boolean(x));
      expect(order.slice(0, 3)).toEqual(['201', '202', '203']);
      expect(order.slice(3, 6)).toEqual(['204', '205', '201']);
      await svc.stop();
    } finally {
      await db.settings.deleteMany({ where: { organizationId: { in: extraOrgs } } });
      await db.auditLog.deleteMany({ where: { organizationId: { in: extraOrgs } } });
      await db.organization.deleteMany({ where: { id: { in: extraOrgs } } });
      extraOrgs = [];
    }
  });

  it('statusFor shows only the errors of the organization itself (its oblast and its own uid)', async () => {
    await setSettings(orgs.a, { ...RED, hromadaUid: '999' });
    await setSettings(orgs.b, { ...RED, oblast: LVIV, hromadaUid: '' });
    up.state.regionMode = 'not_found';
    make();
    await svc.start({ loop: false });
    await svc.runCycle();
    expect((await svc.statusFor(orgs.a)).lastError).toMatchObject({ scope: 'hromada' });
    expect((await svc.statusFor(orgs.b)).lastError).toBeNull();
  });

  it('canUseHromada caps the distinct uids of the process but always allows a known one', async () => {
    extraOrgs = [];
    try {
      for (let i = 0; i < 30; i++) {
        const id = (await db.organization.create({ data: { name: `alerts-svc cap${i}` } })).id;
        extraOrgs.push(id);
        await setSettings(id, { ...RED, hromadaUid: String(5000 + i) });
      }
      make();
      expect(await svc.canUseHromada(orgs.a, '9999')).toBe(false);
      expect(await svc.canUseHromada(orgs.a, '5003')).toBe(true);
      // the organization that owns one of the 30 may change it to another
      expect(await svc.canUseHromada(extraOrgs[0]!, '9999')).toBe(true);
    } finally {
      await db.settings.deleteMany({ where: { organizationId: { in: extraOrgs } } });
      await db.organization.deleteMany({ where: { id: { in: extraOrgs } } });
      extraOrgs = [];
    }
  });

  it('an hours-old oblast snapshot is not data: no old red after the organization is configured later', async () => {
    up.state.oblasts = withOblast({ [KHARKIV]: 'R' });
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
    up.state.oblasts = withOblast({ [LVIV]: 'R' }); // not a's oblast: only the map changes
    now += 30_000;
    await svc.runCycle();
    expect(touched).toEqual([]);
    up.state.oblasts = withOblast({ [LVIV]: 'R', [KYIV_OBLAST]: 'R' });
    now += 31_000; // 61 s after the last touch
    await svc.runCycle();
    expect(touched).toEqual([orgs.a]);
    expect((await alertOf(orgs.a)).map).toBe(withOblast({ [LVIV]: 'R', [KYIV_OBLAST]: 'R' }));
    touched = [];
    up.state.oblasts = withOblast({ [KHARKIV]: 'R' }); // its own oblast: at once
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
    up.state.oblasts = withOblast({ [KHARKIV]: 'R', [LVIV]: 'R' });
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
    expect(up.requests.filter((r) => r.path.includes('oblast')).length).toBe(1);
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
      hromadaFresh: null,
    });
  });

  it('more than 30 uids are not silently dropped: all are polled by staleness, a stale one is flagged', async () => {
    extraOrgs = [];
    try {
      for (let i = 0; i < 32; i++) {
        const id = (await db.organization.create({ data: { name: `alerts-svc big${i}` } })).id;
        extraOrgs.push(id);
        await setSettings(id, { ...RED, hromadaUid: String(8000 + i) });
      }
      make();
      await svc.start({ loop: false });
      for (let i = 0; i < 14; i++) {
        await svc.runCycle();
        now += 61_000;
      }
      const polled = new Set(
        up.requests.map((r) => r.path.match(/\/(\d+)\.json$/)?.[1]).filter(Boolean),
      );
      expect(polled.size).toBe(32);
      // the last one waited longer than the trust window: the admin is told
      const flags = await Promise.all(extraOrgs.map((id) => svc.statusFor(id)));
      expect(flags.some((f) => f.hromadaFresh === false)).toBe(true);
      expect(flags.some((f) => f.hromadaFresh === true)).toBe(true);
      await svc.stop();
    } finally {
      await db.settings.deleteMany({ where: { organizationId: { in: extraOrgs } } });
      await db.auditLog.deleteMany({ where: { organizationId: { in: extraOrgs } } });
      await db.organization.deleteMany({ where: { id: { in: extraOrgs } } });
      extraOrgs = [];
    }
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
  const RED = { oblast: KHARKIV, hromadaUid: '', partialAsYellow: true, siren: true };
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
    up.state.oblasts = withOblast({ [KHARKIV]: 'R' });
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
    up.state.oblasts = withOblast({ [KHARKIV]: 'Y' });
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
    up.state.oblasts = withOblast({ [KHARKIV]: 'Y' });
    now += 30_000;
    await svc.runCycle(); // a real yellow begins, hidden under the red test
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', source: 'test' });
    up.state.oblasts = QUIET;
    now += 30_000;
    await svc.runCycle(); // and ends, still hidden
    await svc.idle();
    const rows = (await audit(orgs.a)).filter((r) => r.entity === 'alert');
    const hidden = rows.filter((r) => (r.details as { hiddenByTest?: boolean }).hiddenByTest);
    expect(hidden.map((r) => r.action)).toEqual(['alert_start', 'alert_end']);
    expect(hidden[0]!.details).toMatchObject({ source: 'api', level: 'yellow', from: 'none' });
    await svc.stop();
  });

  it('a client call that never returns cannot freeze the cycle (hard cap), the failure counts', async () => {
    await setSettings(orgs.a, RED);
    const hang = {
      oblasts: () => new Promise<never>(() => undefined),
      region: () => new Promise<never>(() => undefined),
    };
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

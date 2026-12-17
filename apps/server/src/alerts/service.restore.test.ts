// R2.2 (ADR 0039): the alert state survives a restart of the server. Every test "restarts" by
// stopping one service and starting a NEW one (empty memory) over the same database, the way the
// process does. The provider is the local fake; nothing here reaches the real API.
import { ALERT_OBLAST_REGION_IDS, NO_ALERT, type PlayerAlert } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createAuditWriter } from '../audit/index.js';
import { createPrisma, type PrismaClient } from '../db.js';
import type { Entitlements } from '../platform/entitlements/index.js';
import { gateAlertsByAccess } from '../screens/alert-gate.js';
import { createRequestBudget } from './budget.js';
import { QUIET, alertEntry, startFakeUpstream, type FakeUpstream } from './fake-upstream.js';
import { REGIONS } from './regions/regions.js';
import { createAlertsService, type AlertsService } from './service.js';
import { RESTORE_MAX_AGE_MS, type AlertStateStore } from './state-keeper.js';
import { createPrismaAlertStateStore } from './state-store.js';
import { createAlertsClient } from './upstream.js';

const KHARKIV = 21;
const LVIV = 13;
const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 6, 10, 0, 0);
const iso = (ms: number) => new Date(ms).toISOString();
const oblastId = (slot: number) => ALERT_OBLAST_REGION_IDS[slot]!;
/** An oblast-level alert in `slot`; the provider start time defaults to T0 - 5 min. */
const alertIn = (
  slot: number,
  level: 'Red' | 'Yellow',
  createdAt: string | null = iso(T0 - 5 * MIN),
) => alertEntry(oblastId(slot), level, { createdAt });

let db: PrismaClient;
let up: FakeUpstream;
let orgs: { a: string; b: string; c: string };
let now = T0;
let touched: string[] = [];
let svc: AlertsService;
const logs: string[] = [];
const noop = () => undefined;
const log = {
  info: (...a: unknown[]) => void logs.push(JSON.stringify(a)),
  warn: (...a: unknown[]) => void logs.push(JSON.stringify(a)),
  error: (...a: unknown[]) => void logs.push(JSON.stringify(a)),
  debug: noop,
};

const settings = (oblast: number, over: Record<string, unknown> = {}) => ({
  oblast,
  regionId: '',
  partialAsYellow: true,
  siren: true,
  ...over,
});
async function setSettings(id: string, alerts: unknown) {
  await db.settings.upsert({
    where: { organizationId: id },
    update: { alerts: alerts as object },
    create: { organizationId: id, langRotation: {}, alerts: alerts as object, queue: {} },
  });
}

/** A fresh service (= a freshly started process) over the same database. */
function boot(over: Partial<Parameters<typeof createAlertsService>[0]> = {}): AlertsService {
  svc = createAlertsService({
    db,
    client: createAlertsClient({ baseUrl: up.url, token: up.state.token, deadlineMs: 300 }),
    changes: { touch: (id: string) => void touched.push(id) },
    audit: createAuditWriter(db, log as never),
    onlyOrganizations: Object.values(orgs),
    now: () => now,
    log: log as never,
    budget: createRequestBudget({ max: 100_000, now: () => now }),
    stateStore: createPrismaAlertStateStore(db),
    ...over,
  });
  return svc;
}
/** Stop the running process the way a deploy does (graceful) and let the clock run while it is down. */
async function restart(
  downMs = 20_000,
  over: Partial<Parameters<typeof createAlertsService>[0]> = {},
) {
  await svc.stop();
  now += downMs;
  touched = [];
  return boot(over);
}
const alertOf = (id: string): Promise<PlayerAlert> => svc.playerAlert(id);
const journal = async (id: string) => {
  await svc.idle();
  return db.auditLog.findMany({ where: { organizationId: id }, orderBy: { createdAt: 'asc' } });
};
const actions = async (id: string) => (await journal(id)).map((r) => r.action);

beforeAll(async () => {
  db = createPrisma(undefined, { poolMax: 5, maxWaitMs: 15_000 });
  up = await startFakeUpstream();
  const mk = async (n: string) =>
    (await db.organization.create({ data: { name: `alerts-restore ${n}` } })).id;
  orgs = { a: await mk('a'), b: await mk('b'), c: await mk('c') };
}, 120_000);
afterAll(async () => {
  await svc?.stop();
  const ids = Object.values(orgs);
  await db.alertState.deleteMany();
  await db.auditLog.deleteMany({ where: { organizationId: { in: ids } } });
  await db.settings.deleteMany({ where: { organizationId: { in: ids } } });
  await db.organization.deleteMany({ where: { id: { in: ids } } });
  await up.close();
  await db.$disconnect();
});
beforeEach(async () => {
  await svc?.stop();
  now = T0;
  touched = [];
  logs.length = 0;
  up.state.mode = 'ok';
  delete up.state.retryAfter;
  up.state.alerts = QUIET;
  const ids = Object.values(orgs);
  await db.alertState.deleteMany();
  await db.auditLog.deleteMany({ where: { organizationId: { in: ids } } });
  await db.settings.deleteMany({ where: { organizationId: { in: ids } } });
  await setSettings(orgs.a, settings(KHARKIV));
});

describe.each([
  ['yellow', 'Yellow'],
  ['red', 'Red'],
] as const)('a restart in the middle of a %s alert', (level, word) => {
  it('the boards show the warning at once, before any poll, with the same start time', async () => {
    up.state.alerts = [alertIn(KHARKIV, word)];
    boot();
    await svc.start({ loop: false });
    await svc.runCycle();
    const before = await alertOf(orgs.a);
    expect(before).toMatchObject({ level, source: 'api', data: true, since: iso(T0 - 5 * MIN) });

    await restart(25_000);
    await svc.start({ loop: false });
    // No poll yet: the schedule must not come back.
    const restored = await alertOf(orgs.a);
    expect(restored).toMatchObject({
      level,
      source: 'api',
      since: before.since,
      clearedAt: null,
      oblast: KHARKIV,
    });
    expect(restored.data).toBe(false); // the map says "no data" until a poll confirms
    expect(restored.map).toBeNull();
    expect(svc.peek(orgs.a)).toMatchObject({ level });
    expect(touched).toEqual([]); // nothing changed for the boards: no announcement
  });

  it('the first poll confirms it: data and map return, the journal gets no second start', async () => {
    up.state.alerts = [alertIn(KHARKIV, word)];
    boot();
    await svc.start({ loop: false });
    await svc.runCycle();
    await restart();
    await svc.start({ loop: false });
    await svc.runCycle();
    const a = await alertOf(orgs.a);
    expect(a).toMatchObject({ level, data: true, since: iso(T0 - 5 * MIN), clearedAt: null });
    expect(a.map).not.toBeNull();
    expect(await actions(orgs.a)).toEqual(['alert_start']);
    // and it keeps being one alert for a long time
    for (let i = 0; i < 6; i++) {
      now += 30_000;
      await svc.runCycle();
    }
    expect(await actions(orgs.a)).toEqual(['alert_start']);
  });
});

describe('the alert ends while the server is down', () => {
  it('the first poll after the restart ends it: "Відбій" for 60 s from that moment, one alert_end', async () => {
    up.state.alerts = [alertIn(KHARKIV, 'Red')];
    boot();
    await svc.start({ loop: false });
    await svc.runCycle();
    await restart(10 * MIN);
    await svc.start({ loop: false });
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red' }); // not yet known to be over
    up.state.alerts = QUIET;
    await svc.runCycle();
    const a = await alertOf(orgs.a);
    expect(a).toMatchObject({ level: 'none', since: null, clearedAt: iso(now) });
    expect(touched).toContain(orgs.a); // the boards are told
    const rows = await journal(orgs.a);
    expect(rows.map((r) => r.action)).toEqual(['alert_start', 'alert_end']);
    expect(rows[1]!.details).toMatchObject({ level: 'none', from: 'red' });
    expect(await db.alertState.count()).toBe(0); // and the row is gone
  });

  it('an alert that began and ended during the downtime leaves nothing', async () => {
    boot();
    await svc.start({ loop: false });
    await svc.runCycle();
    await restart(10 * MIN);
    await svc.start({ loop: false });
    await svc.runCycle();
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'none', clearedAt: null });
    expect(await actions(orgs.a)).toEqual([]);
  });

  it('the level changed during the downtime: one alert_change, no second start', async () => {
    up.state.alerts = [alertIn(KHARKIV, 'Yellow')];
    boot();
    await svc.start({ loop: false });
    await svc.runCycle();
    await restart(5 * MIN);
    await svc.start({ loop: false });
    up.state.alerts = [alertIn(KHARKIV, 'Red')];
    await svc.runCycle();
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', since: iso(T0 - 5 * MIN) });
    const rows = await journal(orgs.a);
    expect(rows.map((r) => r.action)).toEqual(['alert_start', 'alert_change']);
    expect(rows[1]!.details).toMatchObject({ level: 'red', from: 'yellow' });
  });
});

describe('the trust window after a restart (30 minutes)', () => {
  it('a state confirmed more than 30 minutes before the restart is stale: nothing is shown', async () => {
    up.state.alerts = [alertIn(KHARKIV, 'Red')];
    boot();
    await svc.start({ loop: false });
    await svc.runCycle();
    await restart(RESTORE_MAX_AGE_MS + MIN);
    await svc.start({ loop: false });
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'none', clearedAt: null });
    // not a false "Відбій" either, and the journal closes the old alert once
    const rows = await journal(orgs.a);
    expect(rows.map((r) => r.action)).toEqual(['alert_start', 'alert_end']);
    expect(rows[1]!.details).toMatchObject({ reason: 'stale', from: 'red' });
    expect(await db.alertState.count()).toBe(0);
    await restart();
    await svc.start({ loop: false });
    expect(await actions(orgs.a)).toEqual(['alert_start', 'alert_end']); // not again
  });

  it('inside the window and the provider says nothing (429): the warning stays', async () => {
    up.state.alerts = [alertIn(KHARKIV, 'Red')];
    boot();
    await svc.start({ loop: false });
    await svc.runCycle();
    await restart(MIN);
    await svc.start({ loop: false });
    up.state.mode = 'too_many';
    await svc.runCycle();
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', data: false });
    now += 20 * MIN;
    up.state.mode = 'server_error';
    await svc.runCycle();
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', data: false });
    expect(await actions(orgs.a)).toEqual(['alert_start']);
  });

  it('30 minutes after the start without any confirmation the alert is not shown as active (journal: stale)', async () => {
    up.state.alerts = [alertIn(KHARKIV, 'Red')];
    boot();
    await svc.start({ loop: false });
    await svc.runCycle();
    await restart(MIN);
    await svc.start({ loop: false });
    up.state.mode = 'server_error';
    now += 30 * MIN + 1_000;
    await svc.runCycle();
    // an alert nobody confirmed is dropped quietly: no «ВІДБІЙ» screen for something never refuted
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'none', clearedAt: null, data: false });
    const rows = await journal(orgs.a);
    expect(rows.map((r) => r.action)).toEqual(['alert_start', 'alert_end']);
    expect(rows[1]!.details).toMatchObject({ reason: 'stale' });
  });

  it('with no polling at all the window still closes by itself (timer), not only at the next cycle', async () => {
    up.state.alerts = [alertIn(KHARKIV, 'Red')];
    boot();
    await svc.start({ loop: false });
    await svc.runCycle();
    await restart(MIN, { restore: { trustMs: 60 } });
    await svc.start({ loop: false });
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red' });
    now += 61;
    await new Promise((r) => setTimeout(r, 150));
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'none', clearedAt: null, map: null });
  });

  it('the window and the trust age are configurable seams', async () => {
    up.state.alerts = [alertIn(KHARKIV, 'Red')];
    boot();
    await svc.start({ loop: false });
    await svc.runCycle();
    await restart(5 * MIN, { restore: { maxAgeMs: 4 * MIN } });
    await svc.start({ loop: false });
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'none' });
  });
});

describe('the start time', () => {
  it('comes from the provider, also after a restart', async () => {
    up.state.alerts = [alertIn(KHARKIV, 'Red', iso(T0 - 40 * MIN))];
    boot();
    await svc.start({ loop: false });
    await svc.runCycle();
    expect((await alertOf(orgs.a)).since).toBe(iso(T0 - 40 * MIN));
    await restart(5 * MIN);
    await svc.start({ loop: false });
    expect((await alertOf(orgs.a)).since).toBe(iso(T0 - 40 * MIN));
    await svc.runCycle();
    expect((await alertOf(orgs.a)).since).toBe(iso(T0 - 40 * MIN));
  });

  it('the server first sees an alert only after a restart: the provider time still wins', async () => {
    boot();
    await svc.start({ loop: false });
    await svc.runCycle();
    await restart(10 * MIN);
    await svc.start({ loop: false });
    up.state.alerts = [alertIn(KHARKIV, 'Red', iso(T0 + 2 * MIN))];
    await svc.runCycle();
    expect((await alertOf(orgs.a)).since).toBe(iso(T0 + 2 * MIN)); // began during the downtime
  });

  it('without a provider time it is the first detection, from the database, never the restart time', async () => {
    up.state.alerts = [alertIn(KHARKIV, 'Red', null)];
    boot();
    await svc.start({ loop: false });
    await svc.runCycle();
    expect((await alertOf(orgs.a)).since).toBe(iso(T0));
    await svc.idle();
    const stored = await db.alertState.findMany();
    expect(stored).toMatchObject([{ regionId: oblastId(KHARKIV), startedSource: 'detected' }]);

    await restart(10 * MIN);
    await svc.start({ loop: false });
    expect((await alertOf(orgs.a)).since).toBe(iso(T0));
    await svc.runCycle();
    expect((await alertOf(orgs.a)).since).toBe(iso(T0));
  });

  it('a provider time in the future is not shown: it is cut to now', async () => {
    up.state.alerts = [alertIn(KHARKIV, 'Red', iso(T0 + 3 * 3_600_000))];
    boot();
    await svc.start({ loop: false });
    await svc.runCycle();
    expect((await alertOf(orgs.a)).since).toBe(iso(T0));
  });
});

describe('a database that fails', () => {
  const broken = (what: 'load' | 'save' | 'remove' | 'all'): AlertStateStore => {
    const fail = async () => {
      throw new Error('connection refused postgresql://user:secret@host/db');
    };
    const real = createPrismaAlertStateStore(db);
    return {
      load: what === 'load' || what === 'all' ? fail : real.load,
      save: what === 'save' || what === 'all' ? fail : real.save,
      remove: what === 'remove' || what === 'all' ? fail : real.remove,
    };
  };

  it('cannot be read at start: the service starts, polls and shows the alert from the answer', async () => {
    up.state.alerts = [alertIn(KHARKIV, 'Red')];
    boot();
    await svc.start({ loop: false });
    await svc.runCycle();
    await restart();
    await svc.stop();
    boot({ stateStore: broken('all') });
    await expect(svc.start({ loop: false })).resolves.toBeUndefined();
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'none' }); // nothing to restore from
    await svc.runCycle();
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', data: true });
    expect(svc.health().status).toBe('ok');
    expect(logs.join('\n')).not.toContain('secret');
    expect(logs.join('\n')).not.toContain('postgresql://');
  });

  it('cannot be written: the poller keeps working from memory and logs the problem rarely', async () => {
    up.state.alerts = [alertIn(KHARKIV, 'Red')];
    boot({ stateStore: broken('save') });
    await svc.start({ loop: false });
    for (let i = 0; i < 10; i++) {
      await svc.runCycle();
      now += 30_000;
    }
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', data: true });
    expect(svc.health().status).toBe('ok');
    await svc.idle();
    const warnings = logs.filter((l) => l.includes('could not be saved'));
    expect(warnings.length).toBe(1);
    expect(logs.join('\n')).not.toContain('secret');
    expect(await db.alertState.count()).toBe(0);
  });

  it('a stop with a failing database does not hang or throw', async () => {
    up.state.alerts = [alertIn(KHARKIV, 'Red')];
    boot({ stateStore: broken('all') });
    await svc.start({ loop: false });
    await svc.runCycle();
    await expect(svc.stop()).resolves.toBeUndefined();
  });
});

describe('how often the database is written', () => {
  it('one hour of polls every 30 s makes a handful of writes, not 120', async () => {
    up.state.alerts = [alertIn(KHARKIV, 'Red')];
    let saves = 0;
    const real = createPrismaAlertStateStore(db);
    boot({
      stateStore: {
        ...real,
        save: (rows) => {
          saves++;
          return real.save(rows);
        },
      },
    });
    await svc.start({ loop: false });
    for (let i = 0; i < 120; i++) {
      await svc.runCycle();
      await svc.idle();
      now += 30_000;
    }
    expect(saves).toBeGreaterThanOrEqual(2);
    expect(saves).toBeLessThanOrEqual(32); // the start + one confirmation per 2 minutes
  });

  it('no alert anywhere: not a single write', async () => {
    let writes = 0;
    const real = createPrismaAlertStateStore(db);
    boot({
      stateStore: {
        ...real,
        save: (r) => (writes++, real.save(r)),
        remove: (r) => (writes++, real.remove(r)),
      },
    });
    await svc.start({ loop: false });
    for (let i = 0; i < 20; i++) {
      await svc.runCycle();
      now += 30_000;
    }
    await svc.stop();
    expect(writes).toBe(0);
  });

  it('stopping writes the last confirmation, so a deploy restart sees a fresh row', async () => {
    up.state.alerts = [alertIn(KHARKIV, 'Red')];
    boot();
    await svc.start({ loop: false });
    await svc.runCycle();
    now += 50_000;
    await svc.runCycle();
    await svc.stop();
    const row = await db.alertState.findUniqueOrThrow({ where: { regionId: oblastId(KHARKIV) } });
    expect(row.lastConfirmedAt.getTime()).toBe(T0 + 50_000);
  });
});

describe('clinics do not mix', () => {
  it('an alert in one oblast is not restored for a clinic of another; no organization id is stored or shown', async () => {
    await setSettings(orgs.b, settings(LVIV));
    up.state.alerts = [alertIn(KHARKIV, 'Red')];
    boot();
    await svc.start({ loop: false });
    await svc.runCycle();
    await restart();
    await svc.start({ loop: false });
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red' });
    expect(await alertOf(orgs.b)).toMatchObject({ level: 'none' });
    expect(await alertOf(orgs.c)).toMatchObject({ level: 'none' }); // no settings at all
    expect(JSON.stringify(await alertOf(orgs.a))).not.toContain(orgs.a);
    const columns = Object.keys((await db.alertState.findMany())[0]!);
    expect(columns).not.toContain('organizationId');
  });

  it('one stored row serves every clinic of the oblast, each by its own settings', async () => {
    await setSettings(orgs.b, settings(KHARKIV, { partialAsYellow: false }));
    const district = REGIONS.children(oblastId(KHARKIV)).find(
      (c) => REGIONS.get(c)?.type === 'District',
    )!;
    up.state.alerts = [alertEntry(district, 'Red', { regionType: 'District', createdAt: iso(T0) })];
    boot();
    await svc.start({ loop: false });
    await svc.runCycle();
    // partial alert: yellow for a, nothing for b (partialAsYellow = false)
    expect((await alertOf(orgs.a)).level).toBe('yellow');
    expect((await alertOf(orgs.b)).level).toBe('none');
    await svc.idle();
    expect(await db.alertState.count()).toBe(1);
    await restart();
    await svc.start({ loop: false });
    expect((await alertOf(orgs.a)).level).toBe('yellow');
    expect((await alertOf(orgs.b)).level).toBe('none');
  });

  it('a clinic with a selected district: the district decides after a restart, as before it', async () => {
    const districts = REGIONS.children(oblastId(KHARKIV)).filter(
      (c) => REGIONS.get(c)?.type === 'District',
    );
    const [alerted, quiet] = [districts[0]!, districts[1]!];
    await setSettings(orgs.a, settings(KHARKIV, { regionId: alerted }));
    await setSettings(orgs.b, settings(KHARKIV, { regionId: quiet }));
    up.state.alerts = [
      alertEntry(alerted, 'Red', { regionType: 'District', createdAt: iso(T0 - MIN) }),
    ];
    boot();
    await svc.start({ loop: false });
    await svc.runCycle();
    expect((await alertOf(orgs.a)).level).toBe('red');
    expect((await alertOf(orgs.b)).level).toBe('none');
    await restart();
    await svc.start({ loop: false });
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', since: iso(T0 - MIN) });
    expect((await alertOf(orgs.b)).level).toBe('none');
  });

  it('an oblast-wide alert is restored for a clinic that selected a district of it', async () => {
    const district = REGIONS.children(oblastId(KHARKIV)).find(
      (c) => REGIONS.get(c)?.type === 'District',
    )!;
    await setSettings(orgs.a, settings(KHARKIV, { regionId: district }));
    up.state.alerts = [alertIn(KHARKIV, 'Yellow')];
    boot();
    await svc.start({ loop: false });
    await svc.runCycle();
    await restart();
    await svc.start({ loop: false });
    expect((await alertOf(orgs.a)).level).toBe('yellow');
  });

  it('a clinic loaded after the start (before the first poll) gets the restored state too, one loaded after a poll does not', async () => {
    up.state.alerts = [alertIn(KHARKIV, 'Red')];
    await setSettings(orgs.b, settings(KHARKIV));
    boot({ onlyOrganizations: [orgs.a] });
    await svc.start({ loop: false });
    await svc.runCycle();
    await restart();
    boot({ onlyOrganizations: [orgs.a, orgs.b] });
    await svc.start({ loop: false });
    expect((await alertOf(orgs.b)).level).toBe('red'); // restored by its settings
    await restart();
    up.state.alerts = QUIET;
    boot({ onlyOrganizations: [orgs.a] });
    await svc.start({ loop: false });
    await svc.runCycle();
    await svc.runCycle();
    expect((await alertOf(orgs.b)).level).toBe('none'); // fresh answer, nothing old
  });
});

describe('the test mode and the closed access are not real alerts', () => {
  it('a test alert is never stored and is gone after a restart; a real one beneath it is stored', async () => {
    boot();
    await svc.start({ loop: false });
    await svc.runCycle();
    await svc.setTest(orgs.a, 'red', { actor: 'admin@example.org' });
    expect((await alertOf(orgs.a)).source).toBe('test');
    now += 30_000;
    await svc.runCycle();
    await svc.idle();
    expect(await db.alertState.count()).toBe(0);
    await restart();
    await svc.start({ loop: false });
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'none', source: 'api' });
    await svc.runCycle();
    expect(await db.alertState.count()).toBe(0);

    // a yellow real alert under a red test: the real one is stored, the test is not
    await svc.setTest(orgs.a, 'red', { actor: 'admin@example.org' });
    up.state.alerts = [alertIn(KHARKIV, 'Yellow')];
    now += 30_000;
    await svc.runCycle();
    expect((await alertOf(orgs.a)).source).toBe('test');
    await restart();
    await svc.start({ loop: false });
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'yellow', source: 'api' });
  });

  it('the restored state is what the gate filters: a closed clinic still sees no alert after a restart', async () => {
    up.state.alerts = [alertIn(KHARKIV, 'Red')];
    boot();
    await svc.start({ loop: false });
    await svc.runCycle();
    await restart();
    await svc.start({ loop: false });
    const entitlements = (status: string) =>
      ({ state: async () => ({ status }) }) as unknown as Entitlements;
    const closed = gateAlertsByAccess(svc, entitlements('closed'));
    const open = gateAlertsByAccess(svc, entitlements('suspended'));
    expect(await closed.playerAlert(orgs.a)).toEqual(NO_ALERT);
    expect((await open.playerAlert(orgs.a)).level).toBe('red');
  });
});

describe('no restore without a provider key', () => {
  it('nothing is polled, so a stored alert could never be refuted: it is not shown', async () => {
    up.state.alerts = [alertIn(KHARKIV, 'Red')];
    boot();
    await svc.start({ loop: false });
    await svc.runCycle();
    await restart();
    boot({ client: null });
    await svc.start({ loop: false });
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'none' });
  });
});

describe('review fixes of R2.2', () => {
  it('M1: the provider keeps failing (429, 5xx, 401) for the whole window: the alert goes quietly, no «ВІДБІЙ»', async () => {
    for (const mode of ['too_many', 'server_error', 'unauthorized'] as const) {
      up.state.mode = 'ok';
      up.state.alerts = [alertIn(KHARKIV, 'Red')];
      boot();
      await svc.start({ loop: false });
      await svc.runCycle();
      await restart(MIN);
      await svc.start({ loop: false });
      up.state.mode = mode;
      await svc.runCycle();
      expect(await alertOf(orgs.a), mode).toMatchObject({ level: 'red' });
      now += 30 * MIN + 2_000;
      await svc.runCycle();
      expect(await alertOf(orgs.a), mode).toMatchObject({ level: 'none', clearedAt: null });
      await svc.stop();
      await db.alertState.deleteMany();
      await db.auditLog.deleteMany({ where: { organizationId: orgs.a } });
      now = T0;
    }
  });

  it('M2: a first poll that was only partly read (skipped entries) does not end a restored alert; the next clean one does', async () => {
    up.state.alerts = [alertIn(KHARKIV, 'Red')];
    boot();
    await svc.start({ loop: false });
    await svc.runCycle();
    await restart();
    await svc.start({ loop: false });
    up.state.alerts = [{ regionId: '1' }, alertIn(LVIV, 'Red')]; // one entry unreadable
    await svc.runCycle();
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', data: true });
    await svc.idle();
    expect(
      await db.alertState.findUnique({ where: { regionId: oblastId(KHARKIV) } }),
    ).not.toBeNull();
    up.state.alerts = QUIET;
    now += 30_000;
    await svc.runCycle();
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'none', clearedAt: iso(now) });
    expect(await actions(orgs.a)).toEqual(['alert_start', 'alert_end']);
  });

  it('M2: a partly read first poll that still has the alert confirms it', async () => {
    up.state.alerts = [alertIn(KHARKIV, 'Red')];
    boot();
    await svc.start({ loop: false });
    await svc.runCycle();
    await restart();
    await svc.start({ loop: false });
    up.state.alerts = [{ regionId: '1' }, alertIn(KHARKIV, 'Red')];
    await svc.runCycle();
    now += 30_000;
    up.state.alerts = [alertIn(KHARKIV, 'Red')];
    await svc.runCycle();
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', clearedAt: null });
  });

  it('L1: the window is closed by its timer for good, whatever the system clock does; a clinic loaded later gets nothing', async () => {
    await setSettings(orgs.b, settings(KHARKIV));
    up.state.alerts = [alertIn(KHARKIV, 'Red')];
    boot();
    await svc.start({ loop: false });
    await svc.runCycle();
    await restart(MIN, { restore: { trustMs: 60 }, onlyOrganizations: [orgs.a] });
    await svc.start({ loop: false });
    now -= 3 * 3_600_000; // the clock jumps back: `now <= restoredUntil` would hold the alert forever
    await new Promise((r) => setTimeout(r, 200));
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'none', clearedAt: null });
    expect(await alertOf(orgs.b)).toMatchObject({ level: 'none' }); // ensure() after the window
    expect(await actions(orgs.b)).toEqual(['alert_start']); // the first process's own start, nothing more
  });

  it('L2: a stored start time later than now (the clock was set back) is cut to now', async () => {
    await db.alertState.create({
      data: {
        regionId: oblastId(KHARKIV),
        status: 'R',
        startedAt: new Date(T0 + 3_600_000),
        startedSource: 'provider',
        lastConfirmedAt: new Date(T0 - MIN),
      },
    });
    boot();
    await svc.start({ loop: false });
    expect(await alertOf(orgs.a)).toMatchObject({ level: 'red', since: iso(T0) });
  });

  it('L5: an answer with no clinic loaded (nothing watched yet) does not delete the stored rows', async () => {
    await db.alertState.create({
      data: {
        regionId: oblastId(KHARKIV),
        status: 'R',
        startedAt: new Date(T0 - MIN),
        startedSource: 'provider',
        lastConfirmedAt: new Date(T0 - MIN),
      },
    });
    boot({ onlyOrganizations: [] });
    svc.ingest({ alerts: [], entries: 0 }, 'poll');
    svc.ingest({ alerts: [], entries: 0 }, 'poll');
    await svc.idle();
    expect(await db.alertState.count()).toBe(1);
  });

  it('L6: health says whether the alert state could be written (a flag, never the error)', async () => {
    up.state.alerts = [alertIn(KHARKIV, 'Red')];
    const real = createPrismaAlertStateStore(db);
    let down = true;
    boot({
      stateStore: {
        ...real,
        save: (rows) => (down ? Promise.reject(new Error('secret dsn')) : real.save(rows)),
      },
    });
    await svc.start({ loop: false });
    expect(svc.health().stateStorageFailing).toBe(false);
    await svc.runCycle();
    await svc.idle();
    expect(svc.health().stateStorageFailing).toBe(true);
    expect(JSON.stringify(svc.health())).not.toContain('secret');
    expect('stateStorageFailing' in (await svc.statusFor(orgs.a))).toBe(false); // not for clinics
    down = false;
    now += 30_000;
    await svc.runCycle();
    await svc.idle();
    expect(svc.health().stateStorageFailing).toBe(false);
  });
});

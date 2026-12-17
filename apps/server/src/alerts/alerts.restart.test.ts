// R2.2 at application level: the real app (registerAlerts, the player state route, the access gate)
// is closed while an alert runs and built again over the same database. The board that asks for its
// state right after the restart must get the warning, not the schedule. Provider: the local fake.
import { ALERT_OBLAST_REGION_IDS, type PlayerState } from '@medtablo/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeKit, type Kit } from '../screens/test-kit.js';
import { createRequestBudget } from './budget.js';
import { QUIET, alertEntry, startFakeUpstream, type FakeUpstream } from './fake-upstream.js';
import { createAlertsClient } from './upstream.js';

const KHARKIV = 21;
let up: FakeUpstream;
let k1: Kit;
let k2: Kit | null = null;

const alertsOptions = () => ({
  client: createAlertsClient({ baseUrl: up.url, token: up.state.token, deadlineMs: 300 }),
  autoStart: false,
  persistState: true,
  budget: createRequestBudget({ max: 100_000 }),
});
const state = (k: Kit, token: string) => k.player('GET', '/api/player/state', { token });
const alertOf = (r: { json(): unknown }) => (r.json() as PlayerState).alert!;

beforeAll(async () => {
  up = await startFakeUpstream();
  k1 = await makeKit({ prefix: 'alerts-restart', app: { alerts: alertsOptions() } });
}, 600_000);
afterAll(async () => {
  await k1.db.alertState.deleteMany();
  await k1.db.settings.deleteMany({
    where: { organizationId: { in: [k1.ids.org, k1.ids.other] } },
  });
  await k2?.close();
  await k1.close();
  await up.close();
});

describe('a restart of the application during an alert', () => {
  it('the first state the board gets after the restart still carries the warning', async () => {
    await k1.db.settings.upsert({
      where: { organizationId: k1.ids.org },
      update: { alerts: { oblast: KHARKIV, partialAsYellow: true, siren: true } },
      create: {
        organizationId: k1.ids.org,
        langRotation: {},
        alerts: { oblast: KHARKIV, partialAsYellow: true, siren: true },
        queue: {},
      },
    });
    const screen = await k1.pairScreen('A');
    up.state.alerts = [
      alertEntry(ALERT_OBLAST_REGION_IDS[KHARKIV]!, 'Red', { createdAt: '2026-12-17T09:41:00Z' }),
    ];
    await k1.app.alerts.start({ loop: false });
    await k1.app.alerts.runCycle();
    expect(alertOf(await state(k1, screen.token))).toMatchObject({ level: 'red', data: true });

    // the deploy: a graceful close, then a new process over the same database
    await k1.app.close();
    k2 = await makeKit({
      prefix: 'alerts-restart',
      shared: k1,
      clock: k1.clock,
      app: { alerts: alertsOptions() },
    });
    await k2.app.alerts.start({ loop: false });
    const res = await state(k2, screen.token);
    expect(res.statusCode).toBe(200);
    expect(alertOf(res)).toMatchObject({
      level: 'red',
      source: 'api',
      since: '2026-12-17T09:41:00.000Z',
      data: false,
      map: null,
      clearedAt: null,
    });
    expect(JSON.stringify(res.json())).not.toContain(k1.ids.org); // no organization id in the answer
    const stored = await k1.db.alertState.findMany();
    expect(stored.map((r) => r.regionId)).toEqual([ALERT_OBLAST_REGION_IDS[KHARKIV]]);
  });

  it('when the alert is over, the first poll of the new process ends it', async () => {
    up.state.alerts = QUIET;
    await k2!.app.alerts.runCycle();
    const a = await k2!.app.alerts.playerAlert(k1.ids.org);
    expect(a).toMatchObject({ level: 'none', data: true });
    expect(a.clearedAt).not.toBeNull();
    await k2!.app.alerts.idle();
    expect(await k2!.db.alertState.count()).toBe(0);
  });
});

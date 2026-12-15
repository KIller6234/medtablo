// Platform monitoring (P1.15, СА-7): the snapshot, the thresholds that raise a notification, and the
// rule that a broken notifier or database never breaks the evaluation.
import { describe, expect, it, vi } from 'vitest';
import type { AlertsHealth } from '../alerts/service.js';
import type { JobHealth } from '../jobs/access-status.js';
import { createNotificationCenter, type Notifier } from '../notify/index.js';
import type { HostStatus } from './host-checks.js';
import { createMonitoring, MASS_OFFLINE_MIN } from './monitor.js';

const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
const job = (o: Partial<JobHealth> = {}): JobHealth => ({
  enabled: true,
  lastRunAt: null,
  lastSuccessAt: null,
  stale: false,
  ...o,
});
const alerts = (o: Partial<AlertsHealth> = {}): AlertsHealth => ({
  status: 'ok',
  hasData: true,
  consecutiveErrors: 0,
  lastError: null,
  lastSuccessAt: new Date(NOW).toISOString(),
  nextAttemptAt: null,
  effectiveIntervalSec: 30,
  unknownRegions: 0,
  ignoredTypes: {},
  snapshotAgeSec: 5,
  ...o,
});

function setup(
  o: {
    db?: () => Promise<void>;
    job?: JobHealth;
    alerts?: AlertsHealth;
    paired?: number;
    online?: number;
    send?: (t: string) => Promise<void>;
    screenError?: boolean;
    host?: () => Promise<HostStatus>;
  } = {},
) {
  const clock = { t: NOW };
  const sent: string[] = [];
  const notifier: Notifier = {
    kind: 'console',
    send: vi.fn(async (t: string) => {
      if (o.send) await o.send(t);
      sent.push(t);
    }),
  };
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const count = vi.fn(async (args: { where: { lastSeenAt?: unknown } }) => {
    if (o.screenError) throw new Error('boom');
    return args.where.lastSeenAt ? (o.online ?? 0) : (o.paired ?? 0);
  });
  const monitoring = createMonitoring({
    db: { screen: { count } } as never,
    checkDb: o.db ?? (async () => {}),
    dbTimeoutMs: 50,
    accessJob: () => o.job ?? job(),
    alerts: () => o.alerts ?? alerts(),
    center: createNotificationCenter({ notifier, log, clock: () => clock.t, dedupMs: 3_600_000 }),
    clock: () => clock.t,
    log,
    ...(o.host ? { host: { check: o.host } } : {}),
  });
  return { monitoring, sent, notifier, log, count, clock };
}

describe('snapshot', () => {
  it('reports the database, the job, the alerts poller and the screens', async () => {
    const { monitoring } = setup({ paired: 10, online: 7 });
    const s = await monitoring.snapshot();
    expect(s.db).toBe('ok');
    expect(s.accessStatusJob.stale).toBe(false);
    expect(s.alerts).toMatchObject({ status: 'ok', problem: false, snapshotAgeSec: 5 });
    expect(s.screens).toEqual({ paired: 10, online: 7, offline: 3 });
    expect(s.problems).toEqual([]);
    expect(s.time).toBe(new Date(NOW).toISOString());
  });

  it('never carries text of an error, a token, an address or a client name', async () => {
    const { monitoring } = setup({
      alerts: alerts({
        status: 'no_data',
        lastError: { kind: 'upstream', httpStatus: 500, at: 'x' },
      }),
      db: async () => {
        throw new Error('connect ECONNREFUSED 10.1.2.3:5432 password=hunter2');
      },
    });
    const text = JSON.stringify(await monitoring.snapshot());
    expect(text).not.toMatch(/ECONNREFUSED|hunter2|10\.1\.2\.3/);
  });

  it('database down: db "down", screens null, a problem, and it does not throw', async () => {
    const { monitoring, count } = setup({
      db: async () => {
        throw new Error('x');
      },
    });
    const s = await monitoring.snapshot();
    expect(s.db).toBe('down');
    expect(s.screens).toBeNull();
    expect(s.problems).toContain('db_down');
    expect(count).not.toHaveBeenCalled();
  });

  it('a hanging database probe times out', async () => {
    const { monitoring } = setup({ db: () => new Promise<void>(() => {}) });
    expect((await monitoring.snapshot()).db).toBe('down');
  });

  it('a failing screen count leaves screens null but the rest works', async () => {
    const { monitoring } = setup({ screenError: true });
    const s = await monitoring.snapshot();
    expect(s.db).toBe('ok');
    expect(s.screens).toBeNull();
  });
});

describe('problems', () => {
  it('stale job (> 26 h) is a problem; a disabled one is not', async () => {
    expect((await setup({ job: job({ stale: true }) }).monitoring.snapshot()).problems).toEqual([
      'access_job_stale',
    ]);
    expect((await setup({ job: job({ enabled: false }) }).monitoring.snapshot()).problems).toEqual(
      [],
    );
  });

  it('alerts: no_data is a problem; no_token, idle, starting, ok and degraded are not', async () => {
    for (const status of ['no_token', 'idle', 'starting', 'ok', 'degraded'] as const) {
      const { monitoring } = setup({ alerts: alerts({ status }) });
      expect((await monitoring.snapshot()).problems, status).toEqual([]);
    }
    const { monitoring } = setup({ alerts: alerts({ status: 'no_data', hasData: false }) });
    expect((await monitoring.snapshot()).problems).toEqual(['alerts_poller']);
  });

  it('screens: mass offline needs the minimum count AND half of the paired screens', async () => {
    const cases: [number, number, boolean][] = [
      [10, 10, false], // everything online
      [10, 6, false], // 4 of 10 offline: under half
      [10, 5, true], // 5 of 10
      [4, 1, true], // 3 of 4
      [2, 0, false], // all offline but fewer than the minimum (a clinic switched off two boards)
      [0, 0, false], // nothing paired
    ];
    expect(MASS_OFFLINE_MIN).toBe(3);
    for (const [paired, online, mass] of cases) {
      const { monitoring } = setup({ paired, online });
      expect(
        (await monitoring.snapshot()).problems.includes('screens_offline'),
        `${paired}/${online}`,
      ).toBe(mass);
    }
  });
});

describe('evaluate', () => {
  it('sends one Ukrainian message per problem, and repeats nothing inside the dedup window', async () => {
    const { monitoring, sent } = setup({
      job: job({ stale: true }),
      alerts: alerts({ status: 'no_data' }),
      paired: 10,
      online: 1,
    });
    await monitoring.evaluate();
    expect(sent).toHaveLength(3);
    expect(sent.join('\n')).toMatch(/щоденна задача/);
    expect(sent.join('\n')).toMatch(/9 з 10/);
    await monitoring.evaluate();
    expect(sent).toHaveLength(3);
  });

  it('sends the database message even though the database is down', async () => {
    const { monitoring, sent } = setup({
      db: async () => {
        throw new Error('x');
      },
    });
    await monitoring.evaluate();
    expect(sent).toEqual([expect.stringMatching(/база даних недоступна/)]);
  });

  it('a failing notifier does not make evaluate throw', async () => {
    const { monitoring, log } = setup({
      job: job({ stale: true }),
      send: async () => {
        throw new Error('telegram down');
      },
    });
    await expect(monitoring.evaluate()).resolves.toBeDefined();
    expect(log.warn).toHaveBeenCalled();
  });

  it('a healthy platform sends nothing', async () => {
    const { monitoring, sent } = setup({ paired: 5, online: 5 });
    expect((await monitoring.evaluate()).problems).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('the alerts message uses human words, not the internal error kind', async () => {
    const { monitoring, sent } = setup({
      alerts: alerts({
        status: 'no_data',
        consecutiveErrors: 3,
        lastError: { kind: 'timeout', at: 'x' },
      }),
    });
    await monitoring.evaluate();
    expect(sent[0]).toMatch(/час очікування вичерпано/);
    expect(sent[0]).not.toMatch(/timeout|upstream/);
  });
});

const HOST_OK: HostStatus = {
  disk: { status: 'ok', freePercent: 40, freeGb: 80 },
  backup: { status: 'ok', ageHours: 3 },
};
const HOST_BAD: HostStatus = {
  disk: { status: 'low', freePercent: 7.5, freeGb: 3.2 },
  backup: { status: 'stale', ageHours: 40 },
};

describe('host checks in the snapshot (R1.8a)', () => {
  it('without host checks configured the snapshot says unknown and raises nothing', async () => {
    const s = await setup().monitoring.snapshot();
    expect(s.disk.status).toBe('unknown');
    expect(s.backup.status).toBe('unknown');
    expect(s.problems).toEqual([]);
  });

  it('low disk and a stale backup are problems with Ukrainian messages without paths', async () => {
    const { monitoring, sent } = setup({ host: async () => HOST_BAD });
    const s = await monitoring.evaluate();
    expect(s.problems).toEqual(expect.arrayContaining(['disk_low', 'backup_stale']));
    expect(s.disk).toEqual(HOST_BAD.disk);
    expect(s.backup).toEqual(HOST_BAD.backup);
    const text = sent.join('\n');
    expect(text).toMatch(/диск/i);
    expect(text).toMatch(/7[.,]5 ?%/);
    expect(text).toMatch(/бекап/i);
    expect(text).toMatch(/40 год/);
    expect(text).not.toMatch(/\/(var|opt|etc)/);
  });

  it('unknown statuses are not problems', async () => {
    const unknown: HostStatus = {
      disk: { status: 'unknown', freePercent: null, freeGb: null },
      backup: { status: 'unknown', ageHours: null },
    };
    const { monitoring, sent } = setup({ host: async () => unknown });
    expect((await monitoring.evaluate()).problems).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('repeats nothing inside the dedup window and announces recovery once', async () => {
    let host = HOST_BAD;
    const { monitoring, sent, clock } = setup({ host: async () => host });
    await monitoring.evaluate();
    clock.t += 5 * 60_000;
    await monitoring.evaluate();
    expect(sent).toHaveLength(2);
    host = HOST_OK;
    clock.t += 5 * 60_000;
    await monitoring.evaluate();
    clock.t += 5 * 60_000;
    await monitoring.evaluate();
    expect(sent).toHaveLength(4);
    expect(sent.slice(2).join('\n')).toMatch(/відновлен|норм/i);
  });

  it('the periodic pass reads the host at most every 5 minutes', async () => {
    const host = vi.fn(async () => HOST_OK);
    const { monitoring, clock } = setup({ host });
    await monitoring.evaluate();
    clock.t += 60_000;
    await monitoring.evaluate();
    expect(host).toHaveBeenCalledTimes(1);
    clock.t += 5 * 60_000;
    await monitoring.evaluate();
    expect(host).toHaveBeenCalledTimes(2);
  });

  it('an unknown status after an alert is not announced as recovery', async () => {
    let host: HostStatus = HOST_BAD;
    const { monitoring, sent, clock } = setup({ host: async () => host });
    await monitoring.evaluate();
    const n = sent.length;
    host = {
      disk: { status: 'unknown', freePercent: null, freeGb: null },
      backup: { status: 'unknown', ageHours: null },
    };
    clock.t += 5 * 60_000;
    await monitoring.evaluate();
    expect(sent).toHaveLength(n);
  });

  it('a throwing host check does not break the snapshot', async () => {
    const { monitoring } = setup({
      host: async () => {
        throw new Error('/secret/path exploded');
      },
    });
    const s = await monitoring.snapshot();
    expect(s.disk.status).toBe('unknown');
    expect(JSON.stringify(s)).not.toMatch(/secret/);
  });
});

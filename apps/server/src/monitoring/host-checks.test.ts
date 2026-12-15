// Host checks (R1.8a): free disk space and the age of the last successful backup, with injected
// statfs/stat/readdir and a fake clock. Nothing here touches the real file system.
import { describe, expect, it } from 'vitest';
import { BACKUP_MARKER, createHostChecks, type HostChecksFs } from './host-checks.js';

const NOW = Date.UTC(2026, 11, 14, 12, 0, 0);
const H = 3_600_000;
const GB = 1024 ** 3;

function fsWith(o: {
  statfs?: Record<string, { bsize: number; blocks: number; bavail: number } | Error>;
  stat?: Record<string, number | Error>;
  dirs?: Record<string, string[] | Error>;
}): HostChecksFs {
  return {
    statfs: async (p) => {
      const v = o.statfs?.[p];
      if (!v) throw new Error('ENOENT /secret/path');
      if (v instanceof Error) throw v;
      return v;
    },
    stat: async (p) => {
      const v = o.stat?.[p];
      if (v === undefined) throw new Error('ENOENT /secret/path');
      if (v instanceof Error) throw v;
      return { mtimeMs: v };
    },
    readdir: async (p) => {
      const v = o.dirs?.[p];
      if (!v) throw new Error('ENOENT /secret/path');
      if (v instanceof Error) throw v;
      return v;
    },
  };
}

const opts = {
  diskPaths: ['/data'],
  backupDir: '/bk',
  minFreePercent: 15,
  minFreeGb: 5,
  backupMaxAgeHours: 26,
  startedAt: NOW - 100 * H,
};
const disk = (blocksFreeGb: number, totalGb: number) => ({
  '/data': { bsize: 1024, blocks: (totalGb * GB) / 1024, bavail: (blocksFreeGb * GB) / 1024 },
});

describe('disk', () => {
  it('ok above both thresholds', async () => {
    const h = createHostChecks({
      ...opts,
      fs: fsWith({ statfs: disk(50, 100) }),
      clock: () => NOW,
    });
    expect((await h.check()).disk).toEqual({ status: 'ok', freePercent: 50, freeGb: 50 });
  });

  it('low under the percent threshold, even with many GB free', async () => {
    const h = createHostChecks({
      ...opts,
      fs: fsWith({ statfs: disk(100, 1000) }),
      clock: () => NOW,
    });
    expect((await h.check()).disk.status).toBe('low');
  });

  it('low under the GB threshold, even with a good percent', async () => {
    const h = createHostChecks({ ...opts, fs: fsWith({ statfs: disk(4, 10) }), clock: () => NOW });
    expect((await h.check()).disk.status).toBe('low');
  });

  it('exactly at the thresholds is still ok', async () => {
    const h = createHostChecks({
      ...opts,
      fs: fsWith({ statfs: disk(15, 100) }),
      clock: () => NOW,
    });
    expect((await h.check()).disk.status).toBe('ok');
  });

  it('the worst path wins', async () => {
    const h = createHostChecks({
      ...opts,
      diskPaths: ['/data', '/apk'],
      fs: fsWith({
        statfs: { ...disk(50, 100), '/apk': { bsize: 1024, blocks: 1000, bavail: 10 } },
      }),
      clock: () => NOW,
    });
    expect((await h.check()).disk.status).toBe('low');
  });

  it('unknown when no path is readable or none is configured, never an error', async () => {
    const a = createHostChecks({ ...opts, fs: fsWith({}), clock: () => NOW });
    expect((await a.check()).disk).toEqual({ status: 'unknown', freePercent: null, freeGb: null });
    const b = createHostChecks({ ...opts, diskPaths: [], fs: fsWith({}), clock: () => NOW });
    expect((await b.check()).disk.status).toBe('unknown');
  });

  it('an unreadable configured path never allows ok; low still wins', async () => {
    const mixed = createHostChecks({
      ...opts,
      diskPaths: ['/data', '/gone'],
      fs: fsWith({ statfs: disk(50, 100) }),
      clock: () => NOW,
    });
    expect((await mixed.check()).disk).toEqual({ status: 'unknown', freePercent: 50, freeGb: 50 });
    const lowOne = createHostChecks({
      ...opts,
      diskPaths: ['/gone', '/data'],
      fs: fsWith({ statfs: disk(4, 10) }),
      clock: () => NOW,
    });
    expect((await lowOne.check()).disk.status).toBe('low');
  });

  it('the numbers are those of the low disk, not of another one', async () => {
    const h = createHostChecks({
      ...opts,
      diskPaths: ['/data', '/apk'],
      // /data: 4 GB of 10 GB (low by GB, 40 %); /apk: 20 GB of 400 GB (5 %, low by percent)
      fs: fsWith({
        statfs: {
          '/data': { bsize: 1024, blocks: (10 * GB) / 1024, bavail: (4 * GB) / 1024 },
          '/apk': { bsize: 1024, blocks: (400 * GB) / 1024, bavail: (20 * GB) / 1024 },
        },
      }),
      clock: () => NOW,
    });
    expect((await h.check()).disk).toEqual({ status: 'low', freePercent: 5, freeGb: 20 });
  });

  it('a zero-size file system does not divide by zero', async () => {
    const h = createHostChecks({
      ...opts,
      fs: fsWith({ statfs: { '/data': { bsize: 1024, blocks: 0, bavail: 0 } } }),
      clock: () => NOW,
    });
    expect((await h.check()).disk.status).toBe('unknown');
  });
});

describe('backup', () => {
  const marker = `/bk/${BACKUP_MARKER}`;
  const run = (fs: HostChecksFs, extra: Partial<typeof opts> = {}) =>
    createHostChecks({ ...opts, ...extra, fs, clock: () => NOW }).check();

  it('fresh marker: ok with the age in hours', async () => {
    const r = await run(fsWith({ stat: { [marker]: NOW - 3 * H } }));
    expect(r.backup).toEqual({ status: 'ok', ageHours: 3 });
  });

  it('older than the threshold: stale', async () => {
    const r = await run(fsWith({ stat: { [marker]: NOW - 27 * H } }));
    expect(r.backup).toEqual({ status: 'stale', ageHours: 27 });
  });

  it('exactly at the threshold is ok', async () => {
    expect((await run(fsWith({ stat: { [marker]: NOW - 26 * H } }))).backup.status).toBe('ok');
  });

  it('a very old marker is stale', async () => {
    const r = await run(fsWith({ stat: { [marker]: NOW - 4000 * H } }));
    expect(r.backup).toEqual({ status: 'stale', ageHours: 4000 });
  });

  it('a slightly future mtime (clock skew) counts as age 0', async () => {
    const r = await run(fsWith({ stat: { [marker]: NOW + 60_000 } }));
    expect(r.backup).toEqual({ status: 'ok', ageHours: 0 });
  });

  it('a far future mtime cannot be trusted: unknown', async () => {
    const r = await run(fsWith({ stat: { [marker]: NOW + 3 * H } }));
    expect(r.backup).toEqual({ status: 'unknown', ageHours: null });
  });

  it('without a marker the newest daily dump is used', async () => {
    const r = await run(
      fsWith({
        dirs: { '/bk': ['medtablo-daily-1.dump', 'medtablo-daily-2.dump', 'notes.txt'] },
        stat: {
          '/bk/medtablo-daily-1.dump': NOW - 50 * H,
          '/bk/medtablo-daily-2.dump': NOW - 2 * H,
        },
      }),
    );
    expect(r.backup).toEqual({ status: 'ok', ageHours: 2 });
  });

  it('empty directory: unknown while the process is young, stale after the threshold', async () => {
    const empty = fsWith({ dirs: { '/bk': [] } });
    expect((await run(empty, { startedAt: NOW - 1 * H })).backup.status).toBe('unknown');
    expect((await run(empty, { startedAt: NOW - 30 * H })).backup).toEqual({
      status: 'stale',
      ageHours: null,
    });
  });

  it('empty directory: restarts more often than the threshold do not hide it (directory mtime)', async () => {
    const fs = fsWith({ dirs: { '/bk': [] }, stat: { '/bk': NOW - 40 * H } });
    // The process started 1 h ago, but the directory has been empty since 40 h ago.
    expect((await run(fs, { startedAt: NOW - 1 * H })).backup).toEqual({
      status: 'stale',
      ageHours: null,
    });
  });

  it('not configured: unknown, no error', async () => {
    const r = await run(fsWith({}), { backupDir: undefined });
    expect(r.backup).toEqual({ status: 'unknown', ageHours: null });
  });

  it('unreadable or missing directory: unknown, no error and no path in the result', async () => {
    const eacces = Object.assign(new Error('EACCES /bk'), { code: 'EACCES' });
    const r = await run(fsWith({ dirs: { '/bk': eacces }, stat: { [marker]: eacces } }));
    expect(r.backup).toEqual({ status: 'unknown', ageHours: null });
    expect(JSON.stringify(r)).not.toMatch(/\/bk|\/data|secret/);
  });
});

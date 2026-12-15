// Host checks (R1.8a): free disk space and the age of the last successful backup. They complement
// the external uptime probe, which cannot see a filling disk or a silently broken backup timer.
//
// The result carries percents, hours and status words only: never a path or an error text. Every
// failure (missing directory, no permission, odd mtime) degrades to `unknown`, which is not an alert.
import { readdir, stat, statfs } from 'node:fs/promises';
import { join } from 'node:path';

/** Written by deploy/backup.sh after a successful daily backup; its mtime is the time of success. */
export const BACKUP_MARKER = '.last-success';
const HOUR_MS = 3_600_000;
/** A marker newer than the clock by more than this cannot be trusted (clock skew tolerance). */
const FUTURE_TOLERANCE_MS = 5 * 60_000;
const DAILY_DUMP = /^medtablo-daily-.*\.dump$/;

export interface HostChecksFs {
  statfs(path: string): Promise<{ bsize: number; blocks: number; bavail: number }>;
  stat(path: string): Promise<{ mtimeMs: number }>;
  readdir(path: string): Promise<string[]>;
}

const realFs: HostChecksFs = {
  statfs: async (p) => {
    const s = await statfs(p);
    return { bsize: s.bsize, blocks: Number(s.blocks), bavail: Number(s.bavail) };
  },
  stat: async (p) => ({ mtimeMs: (await stat(p)).mtimeMs }),
  readdir: (p) => readdir(p),
};

export interface DiskStatus {
  status: 'ok' | 'low' | 'unknown';
  freePercent: number | null;
  freeGb: number | null;
}
export interface BackupStatus {
  status: 'ok' | 'stale' | 'unknown';
  ageHours: number | null;
}
export interface HostStatus {
  disk: DiskStatus;
  backup: BackupStatus;
}

export interface HostChecksOptions {
  /** Directories whose file systems are checked (data, APK storage, backups). */
  diskPaths: string[];
  /** Undefined = not configured: the backup status is `unknown`. */
  backupDir: string | undefined;
  minFreePercent: number;
  minFreeGb: number;
  backupMaxAgeHours: number;
  /** Process start (ms): an empty backup directory is only a problem after a full threshold. */
  startedAt: number;
  clock: () => number;
  fs?: HostChecksFs;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export function createHostChecks(o: HostChecksOptions) {
  const fs = o.fs ?? realFs;

  async function checkDisk(): Promise<DiskStatus> {
    // The reported numbers belong to ONE disk: the worst low one, else the one with least free space.
    let shown: { percent: number; gb: number; low: boolean } | null = null;
    let unreadable = false;
    for (const path of new Set(o.diskPaths)) {
      try {
        const s = await fs.statfs(path);
        const total = s.blocks * s.bsize;
        if (!(total > 0)) {
          unreadable = true;
          continue;
        }
        const free = s.bavail * s.bsize;
        const percent = (free / total) * 100;
        const gb = free / 1024 ** 3;
        const low = percent < o.minFreePercent || gb < o.minFreeGb;
        if (!shown || (low && !shown.low) || (low === shown.low && percent < shown.percent)) {
          shown = { percent, gb, low };
        }
      } catch {
        unreadable = true;
      }
    }
    if (!shown) return { status: 'unknown', freePercent: null, freeGb: null };
    // A configured path that could not be read may hide the full disk: never report `ok` then.
    const status = shown.low ? 'low' : unreadable ? 'unknown' : 'ok';
    return { status, freePercent: round1(shown.percent), freeGb: round1(shown.gb) };
  }

  /** The mtime of the marker, else of the newest daily dump; null when neither is readable. */
  async function lastSuccessMs(dir: string): Promise<{ at: number | null; readable: boolean }> {
    try {
      return { at: (await fs.stat(join(dir, BACKUP_MARKER))).mtimeMs, readable: true };
    } catch {
      // No marker yet (backup.sh of an older release): fall back to the dumps themselves.
    }
    let names: string[];
    try {
      names = await fs.readdir(dir);
    } catch {
      return { at: null, readable: false };
    }
    let newest: number | null = null;
    for (const name of names.filter((n) => DAILY_DUMP.test(n))) {
      try {
        const t = (await fs.stat(join(dir, name))).mtimeMs;
        if (newest === null || t > newest) newest = t;
      } catch {
        // A file that vanished or is unreadable is ignored.
      }
    }
    return { at: newest, readable: true };
  }

  async function checkBackup(): Promise<BackupStatus> {
    if (!o.backupDir) return { status: 'unknown', ageHours: null };
    const now = o.clock();
    const { at, readable } = await lastSuccessMs(o.backupDir);
    if (!readable) return { status: 'unknown', ageHours: null };
    const maxMs = o.backupMaxAgeHours * HOUR_MS;
    if (at === null) {
      // Never backed up. The reference is the older of the process start and the directory mtime, so
      // restarts (deploys) more often than the threshold do not hide a backup that never happens.
      let since = o.startedAt;
      try {
        since = Math.min(since, (await fs.stat(o.backupDir)).mtimeMs);
      } catch {
        // The directory time is unavailable: the process start alone is used.
      }
      return now - since > maxMs
        ? { status: 'stale', ageHours: null }
        : { status: 'unknown', ageHours: null };
    }
    const age = now - at;
    if (age < -FUTURE_TOLERANCE_MS) return { status: 'unknown', ageHours: null };
    const clamped = Math.max(0, age);
    return {
      status: clamped > maxMs ? 'stale' : 'ok',
      ageHours: Math.floor(clamped / HOUR_MS),
    };
  }

  return {
    /** Never throws. */
    async check(): Promise<HostStatus> {
      const [disk, backup] = await Promise.all([
        checkDisk().catch((): DiskStatus => ({
          status: 'unknown',
          freePercent: null,
          freeGb: null,
        })),
        checkBackup().catch((): BackupStatus => ({ status: 'unknown', ageHours: null })),
      ]);
      return { disk, backup };
    },
  };
}
export type HostChecks = ReturnType<typeof createHostChecks>;

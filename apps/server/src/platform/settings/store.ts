// СА-12 (ADR 0048): the settings of the platform, in memory. One table read, secrets opened once;
// a change made through the API reloads the cache at once (`changed()`), and a stale cache refreshes
// itself in the background. Single process (ADR 0017): no cross-process invalidation is needed.
//
// Nothing here logs a value: only key names and error names.
import type { SettingKey } from '@medtablo/shared';
import { settingDef } from '@medtablo/shared';
import type { PrismaClient } from '../../db.js';
import type { SecretBox } from './secret-box.js';

export interface SettingRow {
  value: string | undefined;
  secret: boolean;
  updatedAt: Date;
  updatedBy: string;
  /** A secret that does not open with the current key (lost key, damaged value). */
  unreadable: boolean;
}

type Log = {
  warn(o: unknown, m?: string): void;
};

/** How the mail transport of the app stands after the last change of the mail settings. */
export interface MailStatus {
  /** `env`: SMTP_* (or the console); `platform`: the superadmin's server is active; `failed`: the saved one was refused, the previous stays. */
  state: 'env' | 'platform' | 'failed';
  /** Class of the failure (EAUTH, ECONNREFUSED ...), never a message. */
  code?: string;
}

export interface PlatformSettings {
  /** False without a master key: secrets can neither be saved nor read. */
  readonly secretsAvailable: boolean;
  readonly box: SecretBox | null;
  /** Set by the mail wiring of the app, read by the settings answer. */
  mailStatus: MailStatus;
  /** Reads the table now. Throws on a database error (the cache is kept). */
  load(): Promise<void>;
  /** Reads the table and tells the consumers when something is different (a read of the page). */
  refresh(): Promise<void>;
  /** The value now in the cache, or undefined; never throws, never waits. */
  peek(key: SettingKey): string | undefined;
  rows(): ReadonlyMap<SettingKey, SettingRow>;
  /** After a committed change: reload, then tell the consumers. Never throws: a failed reload is retried. */
  changed(): Promise<void>;
  /** A consumer of a value (the mail transport, the alerts client) is told after every change. */
  onChange(listener: () => void | Promise<void>): () => void;
}

const STALE_MS = 5 * 60_000;
const RETRY_MS = 30_000;

export function createPlatformSettings(deps: {
  db: PrismaClient;
  box: SecretBox | null;
  log: Log;
  now?: () => number;
}): PlatformSettings {
  const { db, box, log } = deps;
  const now = deps.now ?? Date.now;
  let cache = new Map<SettingKey, SettingRow>();
  let signature: string | null = null;
  let loadedAt = 0;
  let lastAttempt = 0;
  /** A change was committed but the cache could not be reloaded: it is stale whatever the clock says. */
  let dirty = false;
  let refreshing: Promise<void> | null = null;
  /** Only the newest read may write the cache: an older one that finishes late is dropped. */
  let generation = 0;
  const listeners = new Set<() => void | Promise<void>>();

  /** Returns true when what is in the cache differs from before. */
  async function read(): Promise<boolean> {
    const mine = ++generation;
    lastAttempt = now();
    const found = await db.platformSetting.findMany();
    const next = new Map<SettingKey, SettingRow>();
    for (const r of found) {
      const def = settingDef(r.key);
      if (!def) continue;
      let value: string | undefined = r.value;
      let unreadable = false;
      // The registry decides what is a secret, not the column of the row.
      if (def.secret) {
        const opened = box ? box.decrypt(r.key, r.value) : null;
        value = opened ?? undefined;
        unreadable = opened === null;
      }
      next.set(r.key as SettingKey, {
        value,
        secret: def.secret,
        updatedAt: r.updatedAt,
        updatedBy: r.updatedBy,
        unreadable,
      });
    }
    if (mine !== generation) return false;
    const sig = JSON.stringify(
      [...next].map(([k, v]) => [k, v.value ?? null, v.updatedAt.getTime(), v.unreadable]),
    );
    const different = sig !== (signature ?? '[]');
    signature = sig;
    cache = next;
    loadedAt = now();
    dirty = false;
    return different;
  }

  async function notify(): Promise<void> {
    await Promise.all(
      [...listeners].map(async (listener) => {
        try {
          await listener();
        } catch (err) {
          log.warn({ err: (err as Error).name }, 'platform settings: a listener failed');
        }
      }),
    );
  }

  const stale = () =>
    (loadedAt === 0 || dirty || now() - loadedAt > STALE_MS) && now() - lastAttempt >= RETRY_MS;

  const store: PlatformSettings = {
    secretsAvailable: box !== null,
    box,
    mailStatus: { state: 'env' },
    async load() {
      await read();
    },
    async refresh() {
      if (await read()) await notify();
    },
    peek(key) {
      if (stale() && !refreshing) {
        // One refresh at a time; the answer of this call is the cache as it is. The next try after
        // a failure is in 30 seconds.
        refreshing = store
          .refresh()
          .catch((err: unknown) => {
            log.warn({ err: (err as Error).name }, 'platform settings: refresh failed');
          })
          .finally(() => {
            refreshing = null;
          });
      }
      return cache.get(key)?.value;
    },
    rows: () => cache,
    async changed() {
      try {
        await read();
      } catch (err) {
        // The change is committed: the caller is not told it failed. The cache is retried.
        dirty = true;
        lastAttempt = now();
        log.warn({ err: (err as Error).name }, 'platform settings: reload after a change failed');
      }
      await notify();
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return store;
}

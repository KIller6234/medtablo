// СА-12 (ADR 0048): reading and changing the settings. A change and its journal row are one
// transaction; the journal gets the key and the fact of the change, NEVER a value.
import { createHash } from 'node:crypto';
import {
  MAIL_TARGET_KEYS,
  PLATFORM_SETTINGS,
  settingDef,
  type SettingKey,
  type SettingsList,
  type SettingView,
} from '@medtablo/shared';
import type { PrismaClient } from '../../db.js';
import { AppError } from '../../http-errors.js';
import { writePlatformAudit } from '../audit.js';
import type { PlatformActor } from '../roles.js';
import type { PlatformSettings } from './store.js';

/** Which of the keys have a value in the server environment (the fallback), by key. */
export type EnvPresence = Partial<Record<SettingKey, boolean>>;

export function listSettings(
  settings: PlatformSettings,
  env: EnvPresence,
  access: { canEdit: boolean; mailReady: boolean },
): SettingsList {
  const rows = settings.rows();
  const items: SettingView[] = PLATFORM_SETTINGS.map((d) => {
    const row = rows.get(d.key);
    const view: SettingView = {
      key: d.key,
      group: d.group,
      secret: d.secret,
      set: row !== undefined,
      updatedAt: row ? row.updatedAt.toISOString() : null,
      updatedBy: row ? row.updatedBy : null,
    };
    // The value of an open setting; a secret is never copied to the answer.
    if (!d.secret && row?.value !== undefined) view.value = row.value;
    if (d.secret && row?.unreadable) view.unreadable = true;
    if (env[d.key] !== undefined) view.envSet = env[d.key] as boolean;
    return view;
  });
  return {
    items,
    canEdit: access.canEdit,
    secretsAvailable: settings.secretsAvailable,
    mailReady: access.mailReady,
    mailStatus: settings.mailStatus,
  };
}

export interface Change {
  actor: PlatformActor;
  ip: string;
  reason: string;
}

export const secretsKeyMissing = () =>
  new AppError(
    409,
    'secrets_key_missing',
    'На сервері не задано PLATFORM_SECRETS_KEY: секрети зберігати не можна',
  );

/** The groups whose change is told to every owner of the platform. */
const NOTIFY_GROUPS: ReadonlySet<string> = new Set(['seller', 'payment']);

const OPEN_VALUE_MAX = 200;

/**
 * What the journal keeps of an open value: the text as it is (cut), but an IBAN only as its last four
 * digits and a fingerprint, so the journal proves WHICH account was set without being a copy of it.
 */
export function journalValue(
  key: SettingKey,
  value: string,
): { value: string; fingerprint?: string } {
  if (key === 'seller.iban') {
    return {
      value: `…${value.slice(-4)}`,
      fingerprint: createHash('sha256').update(value).digest('hex').slice(0, 16),
    };
  }
  return { value: value.slice(0, OPEN_VALUE_MAX) };
}

export interface Applied {
  changed: SettingKey[];
  /** The groups (seller, payment) that changed: the owners are told. */
  notify: { group: 'seller' | 'payment'; keys: SettingKey[] }[];
  mailTargetChanged: boolean;
}

/**
 * Sets (a string) or clears (null) the given keys in one transaction. A change of the mail target
 * without a new password in the same request clears the stored password (it was for another server).
 * The cache is reloaded by the caller after the commit.
 */
export async function applySettings(
  db: PrismaClient,
  settings: PlatformSettings,
  change: Change,
  values: ReadonlyMap<SettingKey, string | null>,
): Promise<Applied> {
  const sealed = new Map<SettingKey, string | null>();
  for (const [key, value] of values) {
    const def = settingDef(key)!;
    if (value === null) {
      sealed.set(key, null);
    } else if (def.secret) {
      if (!settings.box) throw secretsKeyMissing();
      sealed.set(key, settings.box.encrypt(key, value));
    } else {
      sealed.set(key, value);
    }
  }
  const out: Applied = { changed: [], notify: [], mailTargetChanged: false };
  const base = {
    actor: change.actor,
    ip: change.ip,
    entity: 'platform_setting',
    reason: change.reason,
  };
  await db.$transaction(async (tx) => {
    const targetKeys: SettingKey[] = [];
    for (const [key, stored] of sealed) {
      const def = settingDef(key)!;
      const existing = await tx.platformSetting.findUnique({ where: { key } });
      // An open value that is already what it should be is not a change (no row, no letter).
      if (stored !== null && existing && !def.secret && existing.value === stored) continue;
      if (stored === null) {
        if (!existing) continue;
        await tx.platformSetting.delete({ where: { key } });
      } else {
        await tx.platformSetting.upsert({
          where: { key },
          create: { key, value: stored, secret: def.secret, updatedBy: change.actor.email },
          update: { value: stored, secret: def.secret, updatedBy: change.actor.email },
        });
      }
      out.changed.push(key);
      if (MAIL_TARGET_KEYS.includes(key)) targetKeys.push(key);
      const open = !def.secret;
      const facts = (set: boolean, value: string | undefined) => ({
        key,
        group: def.group,
        kind: def.secret ? 'secret' : 'open',
        state: set ? 'set' : 'unset',
        // Open values only; a secret never has a value here, not even a sealed one.
        ...(open && value !== undefined ? journalValue(key, value) : {}),
      });
      await writePlatformAudit(tx, {
        ...base,
        action: stored === null ? 'setting.clear' : 'setting.set',
        entityId: key,
        before: facts(existing !== null, open ? existing?.value : undefined),
        after: facts(stored !== null, open && stored !== null ? stored : undefined),
      });
    }
    if (targetKeys.length > 0) {
      out.mailTargetChanged = true;
      const password = await tx.platformSetting.findUnique({ where: { key: 'mail.password' } });
      const reset = Boolean(password) && !values.has('mail.password');
      if (reset) {
        await tx.platformSetting.delete({ where: { key: 'mail.password' } });
        out.changed.push('mail.password');
      }
      await writePlatformAudit(tx, {
        ...base,
        action: 'setting.mail_target_changed',
        entityId: 'mail.password',
        // Names only: which keys moved and whether the old password was dropped.
        after: { keys: targetKeys, dropped: reset },
      });
    }
    for (const group of NOTIFY_GROUPS) {
      const keys = out.changed.filter((k) => settingDef(k)?.group === group);
      if (keys.length > 0) out.notify.push({ group: group as 'seller' | 'payment', keys });
    }
  });
  return out;
}

export interface RotationResult {
  rotated: number;
  unchanged: number;
  /** Secrets that no key opens: they stay as they are and need to be entered again. */
  unreadable: SettingKey[];
}

/**
 * Re-seals every secret with the current key (ADR 0048, rotation). Each row is replaced only if it
 * is still the row that was read, so a change made at the same moment is not overwritten.
 */
export async function rotateSecrets(
  db: PrismaClient,
  box: NonNullable<PlatformSettings['box']>,
  /** Who ran it, for the journal (the command line has no signed-in user). */
  actor: PlatformActor = { id: '', email: 'cli:platform:rotate-secrets' },
): Promise<RotationResult> {
  const result: RotationResult = { rotated: 0, unchanged: 0, unreadable: [] };
  const rows = await db.platformSetting.findMany({ where: { secret: true } });
  for (const row of rows) {
    if (!settingDef(row.key)) continue;
    const key = row.key as SettingKey;
    const plain = box.decrypt(key, row.value);
    if (plain === null) {
      result.unreadable.push(key);
    } else if (!box.needsRotation(row.value)) {
      result.unchanged += 1;
    } else {
      const done = await db.platformSetting.updateMany({
        where: { key, value: row.value },
        data: { value: box.encrypt(key, plain), updatedAt: row.updatedAt },
      });
      result.rotated += done.count;
    }
  }
  if (result.rotated > 0 || result.unreadable.length > 0) {
    await db.$transaction((tx) =>
      writePlatformAudit(tx, {
        actor,
        ip: null,
        action: 'setting.rotate',
        entity: 'platform_setting',
        // Counters only: no key names with values, no values.
        after: {
          rotated: result.rotated,
          unchanged: result.unchanged,
          unreadable: result.unreadable.length,
        },
        reason: 'Перешифрування секретів новим головним ключем',
      }),
    );
  }
  return result;
}

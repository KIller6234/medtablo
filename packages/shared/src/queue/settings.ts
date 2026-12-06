/// <reference lib="dom" />
// Queue integration settings (task 7.1, ADR 0014): what an organization stores in `Settings.queue`
// and what the admin API accepts. The API key is NOT here: it is a set-only field of the write
// body and a `keySet` flag of the view (the stored ciphertext never leaves the server).
import { z } from 'zod';

export const QUEUE_INTERVAL_MIN_SEC = 5;
export const QUEUE_INTERVAL_MAX_SEC = 30;
export const QUEUE_URL_MAX = 2048;
export const QUEUE_PATH_MAX = 100;
export const QUEUE_PATH_MAX_DEPTH = 6;
export const QUEUE_KEY_PATTERN = /^[\x21-\x7e]{8,512}$/;

/** One path segment: letters, digits, `_`, `-` (an array index is a segment of digits). */
const SEGMENT = /^[\p{L}\p{N}_-]{1,40}$/u;
/** Never a path segment: reaching these would walk the prototype chain. */
export const FORBIDDEN_SEGMENTS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

/** Splits a dotted path; null when it is not a safe path. '' is the empty path (the root). */
export function parseFieldPath(path: string): string[] | null {
  if (path === '') return [];
  if (path.length > QUEUE_PATH_MAX) return null;
  const parts = path.split('.');
  if (parts.length > QUEUE_PATH_MAX_DEPTH) return null;
  for (const p of parts) {
    if (!SEGMENT.test(p) || FORBIDDEN_SEGMENTS.has(p)) return null;
  }
  return parts;
}

const PATH_ERROR = 'Некоректний шлях до поля (літери, цифри, _ - і крапки)';
const pathField = (required: boolean) =>
  z
    .string()
    .trim()
    .refine((v) => parseFieldPath(v) !== null, PATH_ERROR)
    .refine((v) => !required || v !== '', 'Поле обовʼязкове');

/**
 * The URL, syntax only (what a browser form can check). The deployment policy (https only in
 * production, blocked addresses) is applied by the server: it depends on the environment, and an
 * address is only known after DNS resolution.
 */
export function parseQueueUrl(value: string): URL | null {
  if (value.length === 0 || value.length > QUEUE_URL_MAX) return null;
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username !== '' || u.password !== '') return null;
  if (u.hostname === '') return null;
  return u;
}

export interface QueueSettings {
  enabled: boolean;
  /** '' = not set. */
  url: string;
  intervalSec: number;
  /** Dotted path of the array of calls; '' = the answer itself is the array. */
  listField: string;
  ticketField: string;
  cabinetField: string;
}

export const DEFAULT_QUEUE_SETTINGS: QueueSettings = {
  enabled: false,
  url: '',
  intervalSec: 10,
  listField: '',
  ticketField: 'ticket',
  cabinetField: 'cabinet',
};

const urlField = z
  .string()
  .trim()
  .refine((v) => v === '' || parseQueueUrl(v) !== null, {
    message: 'Некоректна адреса: потрібен http(s) без логіна й пароля в адресі',
  });
const intervalField = z.number().int().min(QUEUE_INTERVAL_MIN_SEC).max(QUEUE_INTERVAL_MAX_SEC);

const base = {
  enabled: z.boolean(),
  url: urlField,
  intervalSec: intervalField,
  listField: pathField(false),
  ticketField: pathField(true),
  cabinetField: pathField(true),
};

/** What is stored (no key). */
export const queueSettingsSchema = z.object(base);

/** Body of PUT /api/settings/queue (strict at the route). The key is set-only. */
export const queueSettingsWriteSchema = z
  .object({
    ...base,
    /** New key; absent = keep the stored one. */
    apiKey: z.string().regex(QUEUE_KEY_PATTERN, 'Ключ: 8-512 друкованих символів ASCII').optional(),
    /** true = delete the stored key. */
    clearKey: z.boolean().optional(),
  })
  .strict()
  .refine((v) => !(v.apiKey !== undefined && v.clearKey), {
    message: 'Не можна одночасно задати й видалити ключ',
    path: ['clearKey'],
  })
  .refine((v) => !v.enabled || v.url !== '', {
    message: 'Щоб увімкнути чергу, вкажіть адресу',
    path: ['url'],
  });
export type QueueSettingsWrite = z.infer<typeof queueSettingsWriteSchema>;

/** GET/PUT answer: the settings and whether a key is stored. Never the key. */
export const queueSettingsViewSchema = z.object({ ...base, keySet: z.boolean() });
export type QueueSettingsView = z.infer<typeof queueSettingsViewSchema>;

/** A stored value may be anything (older data, manual edit): bad fields fall back one by one. */
export function toQueueSettings(stored: unknown): QueueSettings {
  const o = (
    stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {}
  ) as Record<string, unknown>;
  const d = DEFAULT_QUEUE_SETTINGS;
  const pick = <K extends keyof QueueSettings>(key: K, schema: z.ZodType<QueueSettings[K]>) => {
    const r = schema.safeParse(o[key]);
    return r.success ? r.data : d[key];
  };
  const out: QueueSettings = {
    enabled: pick('enabled', base.enabled),
    url: pick('url', base.url),
    intervalSec: pick('intervalSec', base.intervalSec),
    listField: pick('listField', base.listField),
    ticketField: pick('ticketField', base.ticketField),
    cabinetField: pick('cabinetField', base.cabinetField),
  };
  // Enabled without an address is not enabled.
  return out.url === '' ? { ...out, enabled: false } : out;
}

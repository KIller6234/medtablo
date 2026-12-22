// СА-12 (ADR 0048): the settings of the platform that the owner keeps in the superadmin: the
// requisites of the seller, the mail, the payment service and the keys of the external services.
// This file is the one list of the keys: the server stores and checks by it, the UI draws by it.
// A value is never echoed in an error message: a rejected key may be a real one.
import { z } from 'zod';
import { UNSAFE_TEXT_ERROR, UNSAFE_TEXT_RE } from './text.js';

export const SETTING_GROUPS = ['seller', 'mail', 'payment', 'external'] as const;
export type SettingGroup = (typeof SETTING_GROUPS)[number];

export const SETTING_KEYS = [
  'seller.name',
  'seller.taxId',
  'seller.address',
  'seller.iban',
  'seller.supportEmail',
  'seller.supportPhone',
  'seller.publicUrl',
  'mail.host',
  'mail.port',
  'mail.user',
  'mail.from',
  'mail.password',
  'payment.provider',
  'payment.merchantId',
  'payment.apiKey',
  'alerts.token',
  'telegram.botToken',
] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];

export interface SettingDef {
  key: SettingKey;
  group: SettingGroup;
  /** Encrypted at rest, never returned: the UI sees only "set / not set". */
  secret: boolean;
}

const def = (key: SettingKey, group: SettingGroup, secret = false): SettingDef => ({
  key,
  group,
  secret,
});

export const PLATFORM_SETTINGS: readonly SettingDef[] = [
  def('seller.name', 'seller'),
  def('seller.taxId', 'seller'),
  def('seller.address', 'seller'),
  def('seller.iban', 'seller'),
  def('seller.supportEmail', 'seller'),
  def('seller.supportPhone', 'seller'),
  def('seller.publicUrl', 'seller'),
  def('mail.host', 'mail'),
  def('mail.port', 'mail'),
  def('mail.user', 'mail'),
  def('mail.from', 'mail'),
  def('mail.password', 'mail', true),
  def('payment.provider', 'payment'),
  def('payment.merchantId', 'payment'),
  def('payment.apiKey', 'payment', true),
  def('alerts.token', 'external', true),
  def('telegram.botToken', 'external', true),
];

const BY_KEY: ReadonlyMap<string, SettingDef> = new Map(PLATFORM_SETTINGS.map((d) => [d.key, d]));
export const isSettingKey = (key: string): key is SettingKey => BY_KEY.has(key);
export const settingDef = (key: string): SettingDef | undefined => BY_KEY.get(key);

/** The keys that say where the mail goes and as whom: a new one drops the stored password (ADR 0048). */
export const MAIL_TARGET_KEYS: readonly SettingKey[] = [
  'mail.host',
  'mail.port',
  'mail.user',
  'mail.from',
];

export type SettingCheck = { ok: true; value: string } | { ok: false; error: string };

const line = (max: number) => (v: string) => v.length >= 1 && v.length <= max;
const safeLine = (v: string) => !UNSAFE_TEXT_RE.test(v);

/** Printable ASCII without spaces: goes into a header or a URL as it is. */
const token = (min: number, max: number) => {
  const re = new RegExp(`^[\\x21-\\x7e]{${min},${max}}$`);
  return (v: string) => re.test(v);
};

/** ISO 13616 check of an IBAN of Ukraine: UA + 27 digits, remainder 1 modulo 97. */
function ibanValid(v: string): boolean {
  if (!/^UA\d{27}$/.test(v)) return false;
  const moved = v.slice(4) + v.slice(0, 4);
  let rest = 0;
  for (const ch of moved) {
    const n = ch >= 'A' ? ch.charCodeAt(0) - 55 : Number(ch);
    rest = Number(`${rest}${n}`) % 97;
  }
  return rest === 1;
}

function httpsOrigin(v: string): boolean {
  if (v.length > 200) return false;
  try {
    const u = new URL(v);
    return (
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash &&
      (u.pathname === '/' || u.pathname === '')
    );
  } catch {
    return false;
  }
}

interface Rule {
  /** Applied to the trimmed value; returns the stored form. */
  prepare?: (v: string) => string;
  valid: (v: string) => boolean;
  error: string;
}

const text = (max: number, what: string): Rule => ({
  valid: (v) => line(max)(v) && safeLine(v),
  error: `${what}: до ${max} символів без керівних символів`,
});

const RULES: Record<SettingKey, Rule> = {
  'seller.name': text(200, 'Назва продавця'),
  'seller.taxId': {
    valid: (v) => /^(\d{8}|\d{10}|\d{12})$/.test(v),
    error: 'Код: 8 цифр (ЄДРПОУ) або 10–12 цифр (ІПН)',
  },
  'seller.address': text(300, 'Адреса'),
  'seller.iban': {
    prepare: (v) => v.replace(/\s+/g, '').toUpperCase(),
    valid: ibanValid,
    error: 'IBAN України: UA і 27 цифр, з вірною контрольною сумою',
  },
  'seller.supportEmail': {
    valid: (v) => v.length <= 254 && z.email().safeParse(v).success,
    error: 'Невірна адреса пошти',
  },
  'seller.supportPhone': {
    valid: (v) => /^\+?[0-9][0-9 ()-]{4,28}[0-9]$/.test(v),
    error: 'Телефон: цифри, пробіли, дужки й дефіси',
  },
  'seller.publicUrl': {
    valid: httpsOrigin,
    error: 'Адреса сайту: https://домен без шляху, без логіна й пароля',
  },
  'mail.host': {
    valid: (v) =>
      v.length <= 253 &&
      /^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*$/.test(v),
    error: 'Сервер пошти: ім’я хоста без пробілів і схеми',
  },
  'mail.port': {
    valid: (v) => /^\d{1,5}$/.test(v) && Number(v) >= 1 && Number(v) <= 65535,
    error: 'Порт: число від 1 до 65535',
  },
  'mail.user': text(256, 'Користувач пошти'),
  'mail.from': {
    valid: (v) => v.length >= 3 && v.length <= 254 && /^[^\s@,;:<>"]+@[^\s@,;:<>"]+$/.test(v),
    error: 'Відправник: одна адреса без імені',
  },
  'mail.password': {
    valid: (v) => line(512)(v) && safeLine(v),
    error: 'Пароль пошти: до 512 символів без керівних символів',
  },
  'payment.provider': text(60, 'Назва платіжного сервісу'),
  'payment.merchantId': text(120, 'Ідентифікатор продавця'),
  'payment.apiKey': {
    valid: token(8, 512),
    error: 'Ключ: від 8 до 512 видимих символів без пробілів',
  },
  'alerts.token': {
    valid: token(16, 128),
    error: 'Ключ Ukraine Alarm: від 16 до 128 видимих символів без пробілів',
  },
  'telegram.botToken': {
    valid: (v) => /^\d{5,15}:[A-Za-z0-9_-]{30,100}$/.test(v),
    error: 'Токен бота Telegram: число, двокрапка й 30–100 символів',
  },
};

/**
 * Checks and normalises one value. Secrets are only trimmed at the ends when they are tokens; a
 * password keeps its spaces (it is not trimmed).
 */
export function validateSettingValue(key: string, raw: string): SettingCheck {
  if (!isSettingKey(key)) return { ok: false, error: 'Невідомий параметр' };
  const rule = RULES[key];
  if (typeof raw !== 'string') return { ok: false, error: rule.error };
  const asIs = key === 'mail.password';
  const base = asIs ? raw : raw.normalize('NFC').trim();
  const value = rule.prepare ? rule.prepare(base) : base;
  return rule.valid(value) ? { ok: true, value } : { ok: false, error: rule.error };
}

const REASON_MAX = 500;
export const settingReasonSchema = z
  .string()
  .trim()
  .min(1)
  .max(REASON_MAX)
  .refine((v) => !UNSAFE_TEXT_RE.test(v.replace(/[\r\n\t]/g, '')), UNSAFE_TEXT_ERROR);

/** One secret or plain value: the value is checked by the key in the route. */
export const settingPutSchema = z
  .object({ value: z.string().min(1).max(1024), reason: settingReasonSchema })
  .strict();
export const settingDeleteSchema = z.object({ reason: settingReasonSchema }).strict();

/** The plain keys of a group at once; `null` clears a key. Secrets have their own route. */
export const settingsPatchSchema = z
  .object({
    values: z.record(z.string().max(40), z.string().max(1024).nullable()),
    reason: settingReasonSchema,
  })
  .strict()
  .superRefine((body, ctx) => {
    const entries = Object.entries(body.values);
    if (entries.length === 0 || entries.length > SETTING_KEYS.length) {
      ctx.addIssue({ code: 'custom', message: 'Немає що зберігати', path: ['values'] });
    }
    for (const [key, value] of entries) {
      const d = settingDef(key);
      if (!d || d.secret) {
        ctx.addIssue({ code: 'custom', message: 'Невідомий параметр', path: ['values', key] });
      } else if (value !== null && value.trim() !== '') {
        const check = validateSettingValue(key, value);
        if (!check.ok)
          ctx.addIssue({ code: 'custom', message: check.error, path: ['values', key] });
      }
    }
  });
export type SettingsPatch = z.infer<typeof settingsPatchSchema>;

/** What the list answers for one key: a secret never has `value`. */
export interface SettingView {
  key: SettingKey;
  group: SettingGroup;
  secret: boolean;
  set: boolean;
  /** Plain keys only. */
  value?: string;
  updatedAt: string | null;
  updatedBy: string | null;
  /** A secret that is stored but does not open with the current master key. */
  unreadable?: true;
  /** The same thing is set in the server environment (the fallback when the key is not set here). */
  envSet?: boolean;
}

export interface SettingsList {
  items: SettingView[];
  canEdit: boolean;
  /** False in production without PLATFORM_SECRETS_KEY: secrets cannot be saved. */
  secretsAvailable: boolean;
  /** True when an e-mail can be sent right now (a test letter makes sense). */
  mailReady: boolean;
  /**
   * Which mail server is working now. `failed`: the saved server was refused when it was tried (the
   * code is the class of the failure, never a message) and the previous one stays.
   */
  mailStatus: { state: 'env' | 'platform' | 'failed'; code?: string };
}

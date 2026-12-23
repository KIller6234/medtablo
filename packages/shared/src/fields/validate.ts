// validateRecord (ADR 0049): one record against a schema. Pure; the same function checks a form, an
// Excel row and an API body. It never throws and returns codes, not texts (the UI translates them).
import { UNSAFE_TEXT_RE } from '../schemas/text.js';
import { FIELD_LIMITS, type FieldDefinition, type FieldSchemaDoc } from './schema.js';

export type FieldValue = string | number | null;

export type FieldErrorCode =
  | 'unknown_field'
  | 'required'
  | 'invalid_type'
  | 'unsafe_text'
  | 'too_short'
  | 'too_long'
  | 'not_a_number'
  | 'out_of_range'
  | 'too_many_decimals'
  | 'bad_time'
  | 'bad_date'
  | 'not_in_options'
  | 'bad_url'
  | 'not_https'
  | 'url_credentials';
export interface FieldError {
  key: string;
  code: FieldErrorCode;
}

export type RecordResult =
  { ok: true; values: Record<string, FieldValue> } | { ok: false; errors: FieldError[] };

type One = { ok: true; value: FieldValue } | { ok: false; code: FieldErrorCode };
const good = (value: FieldValue): One => ({ ok: true, value });
const bad = (code: FieldErrorCode): One => ({ ok: false, code });

/** Counts code points, so an emoji or a combining letter is one character for the user. */
const length = (s: string) => Array.from(s).length;
/** Nothing is parsed from an absurdly long input: it is refused first. */
const HARD_CAP = FIELD_LIMITS.textMax * 2;

const isEmpty = (v: unknown) =>
  v === null || v === undefined || (typeof v === 'string' && v.trim() === '');

function checkText(f: FieldDefinition, raw: string): One {
  if (raw.length > HARD_CAP) return bad('too_long');
  const v = raw.normalize('NFC').trim();
  if (UNSAFE_TEXT_RE.test(v)) return bad('unsafe_text');
  const n = length(v);
  if (n < (f.minLength ?? 0)) return bad('too_short');
  if (n > (f.maxLength ?? FIELD_LIMITS.textDefault)) return bad('too_long');
  return good(v);
}

const NUMBER_RE = /^-?\d{1,15}(?:[.,]\d{1,10})?$/;

function checkNumber(f: FieldDefinition, raw: unknown): One {
  let n: number;
  if (typeof raw === 'number') n = raw;
  else if (typeof raw === 'string') {
    const s = raw.trim();
    if (s.length > 40 || !NUMBER_RE.test(s)) return bad('not_a_number');
    n = Number(s.replace(',', '.'));
  } else return bad('invalid_type');
  if (!Number.isFinite(n)) return bad('not_a_number');
  const lo = f.min ?? -FIELD_LIMITS.numberAbs;
  const hi = f.max ?? FIELD_LIMITS.numberAbs;
  if (n < lo || n > hi) return bad('out_of_range');
  const d = f.decimals ?? 0;
  // toFixed rounds correctly for any |n| below 1e9 with up to 4 decimals; a different number back means
  // the value had more decimals (no scaling, so no float error at 999999999.9999).
  const fixed = Number(n.toFixed(d));
  if (fixed !== n) return bad('too_many_decimals');
  return good(fixed);
}

const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;
function checkTime(raw: string): One {
  const m = TIME_RE.exec(raw.trim());
  return m ? good(`${m[1]!.padStart(2, '0')}:${m[2]!}`) : bad('bad_time');
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const UA_DATE_RE = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/;
function checkDate(raw: string): One {
  const s = raw.trim();
  const iso = ISO_DATE_RE.exec(s);
  const ua = UA_DATE_RE.exec(s);
  const [y, mo, d] = iso
    ? [Number(iso[1]), Number(iso[2]), Number(iso[3])]
    : ua
      ? [Number(ua[3]), Number(ua[2]), Number(ua[1])]
      : [0, 0, 0];
  if (y < 1900 || y > 2100) return bad('bad_date');
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) {
    return bad('bad_date');
  }
  const p = (n: number, w: number) => String(n).padStart(w, '0');
  return good(`${p(y, 4)}-${p(mo, 2)}-${p(d, 2)}`);
}

function checkUrl(raw: string): One {
  const s = raw.trim();
  if (s.length > FIELD_LIMITS.urlMax) return bad('too_long');
  if (UNSAFE_TEXT_RE.test(s) || /\s/u.test(s)) return bad('bad_url');
  if (!/^https:\/\//i.test(s))
    return /^[a-z][a-z0-9+.-]*:/i.test(s) ? bad('not_https') : bad('bad_url');
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return bad('bad_url');
  }
  if (u.protocol !== 'https:' || u.hostname === '') return bad('bad_url');
  if (u.username !== '' || u.password !== '') return bad('url_credentials');
  return good(s);
}

function checkOne(f: FieldDefinition, raw: unknown): One {
  if (f.type === 'number') return checkNumber(f, raw);
  if (typeof raw === 'number' && f.type === 'text') return checkText(f, String(raw));
  if (typeof raw !== 'string') return bad('invalid_type');
  switch (f.type) {
    case 'text':
      return checkText(f, raw);
    case 'time':
      return checkTime(raw);
    case 'date':
      return checkDate(raw);
    case 'select': {
      const v = raw.trim();
      return f.options?.some((o) => o.value === v) ? good(v) : bad('not_in_options');
    }
    default:
      return checkUrl(raw);
  }
}

/**
 * Checks `values` (a plain object of a form, a row or a body) against the schema. Only keys of the
 * schema are read, by own property; a key the schema does not know is an error, so `__proto__` or
 * `constructor` in the input can do nothing. Empty values become `null` (or `required`).
 */
export function validateRecord(schema: FieldSchemaDoc, values: unknown): RecordResult {
  if (typeof values !== 'object' || values === null || Array.isArray(values)) {
    return { ok: false, errors: [{ key: '', code: 'invalid_type' }] };
  }
  const errors: FieldError[] = [];
  const known = new Set(schema.fields.map((f) => f.key));
  for (const key of Object.keys(values)) {
    if (!known.has(key)) errors.push({ key, code: 'unknown_field' });
  }
  const out: Record<string, FieldValue> = {};
  for (const f of schema.fields) {
    const raw: unknown = Object.hasOwn(values, f.key)
      ? (values as Record<string, unknown>)[f.key]
      : undefined;
    if (isEmpty(raw)) {
      if (f.required) errors.push({ key: f.key, code: 'required' });
      else out[f.key] = null;
      continue;
    }
    const r = checkOne(f, raw);
    if (r.ok) out[f.key] = r.value;
    else errors.push({ key: f.key, code: r.code });
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, values: out };
}

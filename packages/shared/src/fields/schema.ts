// СФ-1 (ADR 0049): the schema of the fields of a record, one mechanism for every sector. Pure: no Prisma,
// no Node API, so the superadmin, the cabinet and the server run the same rules.
import { z } from 'zod';
import { nfc, UNSAFE_TEXT_ERROR, UNSAFE_TEXT_RE } from '../schemas/text.js';

export const FIELD_TYPES = ['text', 'number', 'time', 'date', 'select', 'image', 'link'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const FIELD_LIMITS = {
  fields: 40,
  keyMax: 32,
  labelMax: 80,
  hintMax: 200,
  /** Longest text a field may allow, and the default when the schema gives no maximum. */
  textMax: 2000,
  textDefault: 200,
  options: 50,
  optionValueMax: 32,
  /** Numbers stay inside +-this value; decimals up to `decimalsMax`. */
  numberAbs: 1_000_000_000,
  decimalsMax: 4,
  urlMax: 500,
  /** Own fields of one clinic for one product. */
  customPerProduct: 10,
  /** Revisions of a schema that are kept. */
  revisionsKept: 20,
  /** Schemas of one product. */
  schemasPerProduct: 10,
} as const;

export const FIELD_KEY_RE = /^[a-z][a-z0-9_]{0,31}$/;
export const CUSTOM_KEY_PREFIX = 'x_';
export const CUSTOM_KEY_RE = /^x_[a-z0-9_]{1,30}$/;
const OPTION_VALUE_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/** Words that are names of record columns or of JavaScript objects: never a field key. */
export const RESERVED_KEYS: ReadonlySet<string> = new Set([
  'id',
  'key',
  'data',
  'type',
  'organizationid',
  'branchid',
  'zoneid',
  'productcode',
  'createdat',
  'updatedat',
  'sortorder',
  'isoff',
  'translations',
  'constructor',
  'prototype',
  'tostring',
  'valueof',
  'hasownproperty',
  'proto',
]);

const text = (min: number, max: number) =>
  nfc(
    z
      .string()
      .trim()
      .min(min)
      .max(max)
      .refine((v) => !UNSAFE_TEXT_RE.test(v), UNSAFE_TEXT_ERROR),
  );

const labelPair = z.strictObject({
  uk: text(1, FIELD_LIMITS.labelMax),
  en: text(1, FIELD_LIMITS.labelMax),
});
const hintPair = z.strictObject({
  uk: text(0, FIELD_LIMITS.hintMax),
  en: text(0, FIELD_LIMITS.hintMax),
});

const optionSchema = z.strictObject({
  value: z.string().regex(OPTION_VALUE_RE),
  label: labelPair,
});

const bound = z.number().finite().min(-FIELD_LIMITS.numberAbs).max(FIELD_LIMITS.numberAbs);

const fieldBase = z.strictObject({
  key: z.string().regex(FIELD_KEY_RE),
  type: z.enum(FIELD_TYPES),
  label: labelPair,
  hint: hintPair.default({ uk: '', en: '' }),
  required: z.boolean().default(false),
  showOnBoard: z.boolean().default(false),
  showInTable: z.boolean().default(true),
  minLength: z.number().int().min(0).max(FIELD_LIMITS.textMax).optional(),
  maxLength: z.number().int().min(1).max(FIELD_LIMITS.textMax).optional(),
  min: bound.optional(),
  max: bound.optional(),
  decimals: z.number().int().min(0).max(FIELD_LIMITS.decimalsMax).optional(),
  options: z.array(optionSchema).min(1).max(FIELD_LIMITS.options).optional(),
});

const TEXT_ONLY = ['minLength', 'maxLength'] as const;
const NUMBER_ONLY = ['min', 'max', 'decimals'] as const;

/** A limit that does not belong to the type of the field is refused: nothing is silently ignored. */
function refineField(f: z.output<typeof fieldBase>, ctx: z.RefinementCtx): void {
  const bad = (path: string, message: string) =>
    ctx.addIssue({ code: 'custom', path: [path], message });
  for (const p of TEXT_ONLY)
    if (f[p] !== undefined && f.type !== 'text') bad(p, 'limit_not_for_type');
  for (const p of NUMBER_ONLY)
    if (f[p] !== undefined && f.type !== 'number') bad(p, 'limit_not_for_type');
  if (f.options !== undefined && f.type !== 'select') bad('options', 'limit_not_for_type');
  if (f.type === 'select') {
    if (!f.options) bad('options', 'options_required');
    else if (new Set(f.options.map((o) => o.value)).size !== f.options.length) {
      bad('options', 'options_duplicate');
    }
  }
  if (f.minLength !== undefined && f.maxLength !== undefined && f.minLength > f.maxLength) {
    bad('minLength', 'range_inverted');
  }
  if (f.min !== undefined && f.max !== undefined && f.min > f.max) bad('min', 'range_inverted');
}

export const fieldDefinitionSchema = fieldBase.superRefine(refineField);
export type FieldDefinition = z.output<typeof fieldDefinitionSchema>;
export type FieldDefinitionInput = z.input<typeof fieldDefinitionSchema>;

export const fieldSchemaDocSchema = z
  .strictObject({
    v: z.literal(1),
    fields: z.array(fieldDefinitionSchema).max(FIELD_LIMITS.fields),
  })
  .superRefine((doc, ctx) => {
    const seen = new Set<string>();
    doc.fields.forEach((f, i) => {
      const bad = (message: string) =>
        ctx.addIssue({ code: 'custom', path: ['fields', i, 'key'], message });
      if (seen.has(f.key)) bad('key_duplicate');
      seen.add(f.key);
      if (RESERVED_KEYS.has(f.key)) bad('key_reserved');
      if (f.key.startsWith(CUSTOM_KEY_PREFIX)) bad('key_prefix_reserved');
    });
  });
export type FieldSchemaDoc = z.output<typeof fieldSchemaDocSchema>;

/** An own field of a clinic: `x_` key, never required (records saved earlier must stay valid). */
export const customFieldSchema = fieldBase
  .extend({ key: z.string().regex(CUSTOM_KEY_RE), required: z.literal(false).default(false) })
  .superRefine(refineField);

export const customFieldsInputSchema = z
  .strictObject({
    fields: z.array(customFieldSchema).max(FIELD_LIMITS.customPerProduct),
    /** The caller has seen the warnings of `diffSchemas` and accepts them. */
    confirmWarnings: z.boolean().default(false),
  })
  .superRefine((v, ctx) => {
    if (new Set(v.fields.map((f) => f.key)).size !== v.fields.length) {
      ctx.addIssue({ code: 'custom', path: ['fields'], message: 'key_duplicate' });
    }
  });
export type CustomFieldsInput = z.output<typeof customFieldsInputSchema>;

export const EMPTY_FIELD_SCHEMA: FieldSchemaDoc = { v: 1, fields: [] };

// ---- change rule (ADR 0049) ----

export type SchemaChangeCode =
  | 'type_change_forbidden'
  | 'key_retired'
  | 'field_removed'
  | 'option_removed'
  | 'limit_tightened'
  | 'required_added';
export interface SchemaChangeIssue {
  key: string;
  code: SchemaChangeCode;
}

type Typed = Pick<FieldDefinition, 'key' | 'type'>;

/** The limits of a field with the defaults the validator applies, so "unset" and "default" compare equal. */
function effective(f: FieldDefinition) {
  return {
    minLength: f.type === 'text' ? (f.minLength ?? 0) : 0,
    maxLength: f.type === 'text' ? (f.maxLength ?? FIELD_LIMITS.textDefault) : Infinity,
    min: f.type === 'number' ? (f.min ?? -FIELD_LIMITS.numberAbs) : -Infinity,
    max: f.type === 'number' ? (f.max ?? FIELD_LIMITS.numberAbs) : Infinity,
    decimals: f.type === 'number' ? (f.decimals ?? 0) : 0,
  };
}

/**
 * Compares two versions of a schema. An errors entry stops the save (the type of a key never changes,
 * not even for a key that was removed earlier: `retired` are the older versions that are still kept);
 * a warnings entry needs the caller's confirmation (data may become hidden or invalid).
 */
export function diffSchemas(
  prev: { fields: readonly FieldDefinition[] },
  next: { fields: readonly FieldDefinition[] },
  retired: readonly { fields: readonly Typed[] }[] = [],
): { errors: SchemaChangeIssue[]; warnings: SchemaChangeIssue[] } {
  const errors: SchemaChangeIssue[] = [];
  const warnings: SchemaChangeIssue[] = [];
  const now = new Map(next.fields.map((f) => [f.key, f]));
  const before = new Set(prev.fields.map((f) => f.key));
  for (const old of prev.fields) {
    const cur = now.get(old.key);
    if (!cur) {
      warnings.push({ key: old.key, code: 'field_removed' });
      continue;
    }
    if (cur.type !== old.type) {
      errors.push({ key: old.key, code: 'type_change_forbidden' });
      continue;
    }
    if (!old.required && cur.required) warnings.push({ key: old.key, code: 'required_added' });
    const kept = new Set((cur.options ?? []).map((o) => o.value));
    if ((old.options ?? []).some((o) => !kept.has(o.value))) {
      warnings.push({ key: old.key, code: 'option_removed' });
    }
    const a = effective(old);
    const b = effective(cur);
    if (
      b.maxLength < a.maxLength ||
      b.minLength > a.minLength ||
      b.max < a.max ||
      b.min > a.min ||
      b.decimals < a.decimals
    ) {
      warnings.push({ key: old.key, code: 'limit_tightened' });
    }
  }
  const seen = new Set<string>();
  for (const doc of retired) {
    for (const old of doc.fields) {
      const cur = now.get(old.key);
      if (cur && !before.has(old.key) && cur.type !== old.type && !seen.has(old.key)) {
        seen.add(old.key);
        errors.push({ key: old.key, code: 'key_retired' });
      }
    }
  }
  return { errors, warnings };
}

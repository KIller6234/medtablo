import type { FieldErrorCode } from '@medtablo/shared';
import { t, type MessageKey } from '../../i18n/uk.js';

const PROBLEMS: Record<string, MessageKey> = {
  key: 'fieldSchemas.problem.key',
  key_duplicate: 'fieldSchemas.problem.key_duplicate',
  key_reserved: 'fieldSchemas.problem.key_reserved',
  key_prefix_reserved: 'fieldSchemas.problem.key_prefix_reserved',
  label: 'fieldSchemas.problem.label',
  hint: 'fieldSchemas.problem.hint',
  minLength: 'fieldSchemas.problem.minLength',
  maxLength: 'fieldSchemas.problem.maxLength',
  min: 'fieldSchemas.problem.min',
  max: 'fieldSchemas.problem.max',
  decimals: 'fieldSchemas.problem.decimals',
  options: 'fieldSchemas.problem.options',
  limit_not_for_type: 'fieldSchemas.problem.limit_not_for_type',
  options_required: 'fieldSchemas.problem.options_required',
  options_duplicate: 'fieldSchemas.problem.options_duplicate',
  range_inverted: 'fieldSchemas.problem.range_inverted',
  fields: 'fieldSchemas.problem.fields',
};

/** The text of a problem code of the draft; an unknown code gets the general text. */
export const problemText = (code: string): string =>
  t(PROBLEMS[code] ?? 'fieldSchemas.problem.other');

export const valueErrorText = (code: FieldErrorCode): string => t(`fieldSchemas.value.${code}`);

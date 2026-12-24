import { SCREEN_LIMITS, pairCodeSchema, screenNameSchema } from '@medtablo/shared';
import { ApiError } from '../../api/errors.js';
import { t, tf } from '../../i18n/uk.js';

/** The code as typed: spaces, dashes and dots (123-456, 123.456) are ignored. */
export const normalizeCode = (raw: string): string => raw.replace(/[\s.-]+/g, '');
export const isCode = (v: string): boolean => pairCodeSchema.safeParse(v).success;

/** The shared schema decides; this only picks the Ukrainian sentence for the first problem. */
export function nameError(raw: string): string | undefined {
  const r = screenNameSchema.safeParse(raw);
  if (r.success) return undefined;
  const code = r.error.issues[0]?.code;
  if (code === 'too_small') return t('screens.nameRequired');
  if (code === 'too_big') return tf('screens.nameTooLong', { max: SCREEN_LIMITS.nameMax });
  return t('screens.nameUnsafe');
}

export const isGone = (e: unknown): boolean => e instanceof ApiError && e.status === 404;

export type ApiFailure =
  /** The code is wrong, used or expired: back to the code field. */
  | { kind: 'code'; message: string }
  | { kind: 'floor'; message: string }
  /** The access to the product of the template refuses the write: shown beside the template field. */
  | { kind: 'template'; message: string }
  /** The group, hall or stop is gone (or foreign): shown beside the target field. */
  | { kind: 'target'; message: string }
  | { kind: 'general'; message: string };

const waitMinutes = (e: ApiError): number => {
  const sec = (e.details as { retryAfterSec?: unknown } | undefined)?.retryAfterSec;
  return typeof sec === 'number' && sec > 0 ? Math.max(1, Math.ceil(sec / 60)) : 15;
};

/** Maps the server's answer to what the dialog shows; a wrong code never reveals why it is wrong. */
export function apiFailure(e: unknown): ApiFailure {
  if (e instanceof ApiError) {
    if (e.code === 'pair_code_invalid')
      return { kind: 'code', message: t('screens.pair.codeInvalid') };
    if (e.code === 'pair_rate_limited') {
      return { kind: 'code', message: tf('screens.pair.rateLimited', { minutes: waitMinutes(e) }) };
    }
    if (e.code === 'floor_not_found') return { kind: 'floor', message: t('screens.floorMissing') };
    if (e.code === 'branch_forbidden')
      return { kind: 'floor', message: t('screens.floorRequired') };
    if (
      e.code === 'access_not_started' ||
      e.code === 'access_suspended' ||
      e.code === 'access_closed' ||
      e.code === 'product_not_available'
    ) {
      return { kind: 'template', message: e.message };
    }
    if (
      e.code === 'group_not_found' ||
      e.code === 'venue_not_found' ||
      e.code === 'stop_not_found'
    ) {
      return { kind: 'target', message: e.message };
    }
    if (e.code === 'screen_limit') return { kind: 'general', message: t('screens.limit') };
    return { kind: 'general', message: e.message };
  }
  return { kind: 'general', message: t('common.error') };
}

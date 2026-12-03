import { z } from 'zod';
import { ApiError } from '../../api/errors.js';
import { t } from '../../i18n/uk.js';
import { lt, ltf } from './messages.js';

export type SaveErrorKind =
  | 'conflict'
  | 'rateLimited'
  | 'tooLarge'
  | 'network'
  | 'forbidden'
  | 'invalidStrings'
  | 'notFound'
  | 'unauthorized'
  | 'other';

export interface SaveProblem {
  kind: SaveErrorKind;
  message: string;
  retryAfter?: number;
  /** `invalid_strings`: which keys the server refused and why. */
  rows?: { key: string; reason: string }[];
}

/** A request bigger than this that dies without an answer was most likely cut off by a size limit. */
export const BIG_PAYLOAD_BYTES = 256 * 1024;

const detailsSchema = z.array(z.object({ key: z.string(), reason: z.string() }));

/**
 * Turns a failed save into one clear sentence and a kind the editor reacts to. A 429 is NOT a
 * logout (the session is fine: wait and repeat); 401 is handled by the shared client (login screen);
 * a socket error on a big upload is usually a size limit, not a dead network.
 */
export function describeSaveError(err: unknown, ctx: { payloadBytes?: number } = {}): SaveProblem {
  if (!(err instanceof ApiError)) return { kind: 'other', message: t('common.error') };
  if (err.status === 401) return { kind: 'unauthorized', message: t('login.sessionExpired') };
  if (err.status === 403) return { kind: 'forbidden', message: lt('error.forbidden') };
  if (err.status === 409 && err.code === 'write_conflict')
    return { kind: 'conflict', message: lt('error.conflict') };
  if (err.status === 429) {
    const { retryAfter } = err;
    return {
      kind: 'rateLimited',
      message:
        retryAfter !== undefined
          ? ltf('error.rateLimited', { n: retryAfter })
          : lt('error.rateLimitedNoTime'),
      ...(retryAfter !== undefined ? { retryAfter } : {}),
    };
  }
  // The dev proxy / a reverse proxy may answer a cut-off large upload with 502/503/504.
  const gateway = err.status === 502 || err.status === 503 || err.status === 504;
  if (gateway && (ctx.payloadBytes ?? 0) > BIG_PAYLOAD_BYTES)
    return { kind: 'tooLarge', message: lt('error.networkBig') };
  if (err.status === 413) return { kind: 'tooLarge', message: lt('error.tooLarge') };
  if (err.status === 0 || err.code === 'network') {
    const big = (ctx.payloadBytes ?? 0) > BIG_PAYLOAD_BYTES;
    return {
      kind: big ? 'tooLarge' : 'network',
      message: lt(big ? 'error.networkBig' : 'error.network'),
    };
  }
  if (err.status === 404) return { kind: 'notFound', message: lt('error.notFound') };
  if (err.status === 400 && err.code === 'invalid_strings') {
    const rows = detailsSchema.safeParse(err.details);
    return {
      kind: 'invalidStrings',
      message: lt('error.invalidStrings'),
      ...(rows.success ? { rows: rows.data } : {}),
    };
  }
  return { kind: 'other', message: err.message };
}

/** Size of the JSON body in UTF-8 bytes (what the server's body limit counts). */
export const payloadBytes = (body: unknown): number =>
  new TextEncoder().encode(JSON.stringify(body)).length;

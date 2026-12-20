import {
  heartbeatResponseSchema,
  pairRequestResponseSchema,
  pairStatusResponseSchema,
  playerStateSchema,
  type Heartbeat,
  type PairRequestResponse,
  type PairStatusResponse,
  type PlayerState,
} from '@medtablo/shared';
import type { z } from 'zod';
import { PLAYER_VERSION, clientKind } from '../config.js';

/** `status` 0 = no network / unreadable answer. The player never throws on a failed call. */
export type ApiResult<T> =
  | { ok: true; data: T; etag?: string | null }
  | { ok: false; status: number; code: string | null; retryAfterSec: number | null };

/** A hung connection must not stop the 30 s loop. */
const REQUEST_TIMEOUT_MS = 15_000;

export type FetchLike = typeof fetch;

/** A state read: a fresh body (with its ETag) or `notModified` (304: keep what is on screen). */
export type StateResult =
  | { ok: true; notModified?: false; data: PlayerState; etag?: string | null }
  | { ok: true; notModified: true }
  | Extract<ApiResult<never>, { ok: false }>;

export interface PlayerApi {
  requestPair(): Promise<ApiResult<PairRequestResponse>>;
  pairStatus(token: string): Promise<ApiResult<PairStatusResponse>>;
  /** `etag` of the held state: sent as `If-None-Match`, a 304 comes back as `notModified`. */
  state(token: string, etag?: string | null): Promise<StateResult>;
  heartbeat(token: string, beat: Heartbeat): Promise<ApiResult<{ serverTime: string }>>;
}

export function createApi(fetchImpl: FetchLike = (...a) => fetch(...a)): PlayerApi {
  async function call<S extends z.ZodType>(
    path: string,
    schema: S,
    init: { method: 'GET' | 'POST'; token?: string; body?: unknown; etag?: string | null },
  ): Promise<ApiResult<z.infer<S>>> {
    try {
      const res = await fetchImpl(path, {
        method: init.method,
        cache: 'no-store',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
          ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
          ...(init.etag ? { 'if-none-match': init.etag } : {}),
          ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });
      // Only a request that sent If-None-Match can get a 304; `state` maps it to `notModified`.
      if (res.status === 304) return { ok: false, status: 304, code: null, retryAfterSec: null };
      if (!res.ok) return await failure(res);
      const parsed = schema.safeParse(await res.json());
      return parsed.success
        ? { ok: true, data: parsed.data, etag: res.headers.get('etag') }
        : { ok: false, status: 0, code: 'bad_response', retryAfterSec: null };
    } catch {
      return { ok: false, status: 0, code: null, retryAfterSec: null };
    }
  }

  return {
    requestPair: () =>
      call('/api/player/pair/request', pairRequestResponseSchema, {
        method: 'POST',
        body: { client: clientKind(), v: PLAYER_VERSION },
      }),
    pairStatus: (token) =>
      call('/api/player/pair/status', pairStatusResponseSchema, { method: 'GET', token }),
    state: async (token, etag) => {
      const r = await call('/api/player/state', playerStateSchema, { method: 'GET', token, etag });
      return !r.ok && r.status === 304 && etag ? { ok: true, notModified: true } : r;
    },
    heartbeat: (token, beat) =>
      call('/api/player/heartbeat', heartbeatResponseSchema, {
        method: 'POST',
        token,
        body: beat,
      }),
  };
}

async function failure(res: Response): Promise<ApiResult<never>> {
  let code: string | null = null;
  try {
    const body = (await res.json()) as { error?: { code?: unknown } };
    if (typeof body.error?.code === 'string') code = body.error.code;
  } catch {
    /* not JSON (proxy page) */
  }
  const ra = Number(res.headers.get('retry-after'));
  return {
    ok: false,
    status: res.status,
    code,
    retryAfterSec: Number.isFinite(ra) && ra > 0 ? ra : null,
  };
}

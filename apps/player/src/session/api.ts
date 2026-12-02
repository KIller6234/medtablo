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
import { CLIENT_KIND, PLAYER_VERSION } from '../config.js';

/** `status` 0 = no network / unreadable answer. The player never throws on a failed call. */
export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; code: string | null; retryAfterSec: number | null };

/** A hung connection must not stop the 30 s loop. */
const REQUEST_TIMEOUT_MS = 15_000;

export type FetchLike = typeof fetch;

export interface PlayerApi {
  requestPair(): Promise<ApiResult<PairRequestResponse>>;
  pairStatus(token: string): Promise<ApiResult<PairStatusResponse>>;
  state(token: string): Promise<ApiResult<PlayerState>>;
  heartbeat(token: string, beat: Heartbeat): Promise<ApiResult<{ serverTime: string }>>;
}

export function createApi(fetchImpl: FetchLike = (...a) => fetch(...a)): PlayerApi {
  async function call<S extends z.ZodType>(
    path: string,
    schema: S,
    init: { method: 'GET' | 'POST'; token?: string; body?: unknown },
  ): Promise<ApiResult<z.infer<S>>> {
    try {
      const res = await fetchImpl(path, {
        method: init.method,
        cache: 'no-store',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
          ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
          ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });
      if (!res.ok) return await failure(res);
      const parsed = schema.safeParse(await res.json());
      return parsed.success
        ? { ok: true, data: parsed.data }
        : { ok: false, status: 0, code: 'bad_response', retryAfterSec: null };
    } catch {
      return { ok: false, status: 0, code: null, retryAfterSec: null };
    }
  }

  return {
    requestPair: () =>
      call('/api/player/pair/request', pairRequestResponseSchema, {
        method: 'POST',
        body: { client: CLIENT_KIND, v: PLAYER_VERSION },
      }),
    pairStatus: (token) =>
      call('/api/player/pair/status', pairStatusResponseSchema, { method: 'GET', token }),
    state: (token) => call('/api/player/state', playerStateSchema, { method: 'GET', token }),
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

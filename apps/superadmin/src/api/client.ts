import { z } from 'zod';
import { t } from '../i18n/uk.js';
import { ApiError } from './errors.js';
import { withStepUp } from './stepUp.js';

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface RequestOptions<S extends z.ZodType | undefined = undefined> {
  body?: unknown;
  schema?: S;
  signal?: AbortSignal;
  /** Extra request headers (a one-time token that must not go into a URL). */
  headers?: Record<string, string>;
  /** Startup probe: 401 means "anonymous", not "session expired". */
  quiet401?: boolean;
  /** The step-up call itself: a `step_up_required` answer is an error, not a reason to ask. */
  noStepUp?: boolean;
}

type Listener = () => void;
const unauthorizedListeners = new Set<Listener>();

/** Subscribe to "the session is gone" (401 on any call except the sign-in). Returns unsubscribe. */
export function onUnauthorized(listener: Listener): () => void {
  unauthorizedListeners.add(listener);
  return () => unauthorizedListeners.delete(listener);
}

export const LOGIN_PATH = '/api/platform/auth/login';

const errorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }),
});

async function readError(res: Response): Promise<ApiError> {
  try {
    const { code, message, details } = errorSchema.parse(await res.json()).error;
    // A 403 is "no right" in one voice; the step-up answer is a different thing (ADR 0038).
    return new ApiError(
      res.status,
      code,
      res.status === 403 && code !== 'step_up_required' ? t('common.forbidden') : message,
      details,
    );
  } catch {
    return new ApiError(res.status, 'unknown', t('common.error'));
  }
}

/**
 * The one entry point for the API: same-origin relative URL, cookie session, JSON in and out. The
 * browser sets Origin itself; nothing secret is handled in JS.
 */
export function request<S extends z.ZodType | undefined = undefined>(
  method: Method,
  path: string,
  options: RequestOptions<S> = {},
): Promise<S extends z.ZodType ? z.infer<S> : undefined> {
  return options.noStepUp
    ? send(method, path, options)
    : withStepUp(() => send(method, path, options));
}

async function send<S extends z.ZodType | undefined>(
  method: Method,
  path: string,
  options: RequestOptions<S>,
): Promise<S extends z.ZodType ? z.infer<S> : undefined> {
  const headers = new Headers({ Accept: 'application/json' });
  const init: RequestInit = { method, headers, credentials: 'same-origin' };
  for (const [name, value] of Object.entries(options.headers ?? {})) headers.set(name, value);
  if (method === 'GET') init.cache = 'no-store';
  if (options.body !== undefined) {
    headers.set('Content-Type', 'application/json');
    init.body = JSON.stringify(options.body);
  }
  if (options.signal) init.signal = options.signal;

  let res: Response;
  try {
    res = await fetch(path, init);
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new ApiError(0, 'network', t('common.network'));
  }

  if (!res.ok) {
    const err = await readError(res);
    if (res.status === 401 && path !== LOGIN_PATH && !options.quiet401) {
      unauthorizedListeners.forEach((l) => l());
    }
    throw err;
  }
  if (res.status === 204) return undefined as never;
  try {
    const data: unknown = await res.json();
    return (options.schema ? options.schema.parse(data) : data) as never;
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new ApiError(res.status, 'bad_response', t('common.error'));
  }
}

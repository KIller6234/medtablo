import { apiErrorSchema } from '@medtablo/shared';
import type { z } from 'zod';
import { t } from '../i18n/uk.js';
import { EMAIL_NOT_VERIFIED_CODE, EMAIL_NOT_VERIFIED_EVENT } from './emailVerificationEvent.js';
import { ApiError } from './errors.js';

/** Fired on `window` when the server refuses a call because of the access (view-only, option off). */
export const ACCESS_REFUSED_EVENT = 'medtablo:access-refused';

/** Fired when the chosen branch is no longer allowed (rights or access changed): ask again. */
export const BRANCH_REFUSED_EVENT = 'medtablo:branch-refused';

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface RequestOptions<S extends z.ZodType | undefined = undefined> {
  body?: unknown;
  /** Raw file bytes instead of JSON (the logo upload); the server decides the type from the content. */
  file?: Blob;
  schema?: S;
  signal?: AbortSignal;
  /** Do not send the active branch (a call about the whole clinic: ticker, screens). */
  allBranches?: boolean;
  /** Startup probe (`auth/me`): 401 means "anonymous", not "session expired". */
  quiet401?: boolean;
}

/**
 * The branch chosen in the header switcher (R2.3, ADR 0030). It is sent as a hint with the calls
 * that list and write floors and doctors; the server checks it against the branches of the clinic.
 * `null` (the switcher is off or has no answer yet) sends nothing, and the server uses the first branch.
 */
let activeBranchId: string | null = null;
export function setActiveBranch(id: string | null): void {
  activeBranchId = id;
}
const BRANCH_SCOPED = /^\/api\/(floors|doctors|education|sport|culture|transport)(?:[/?]|$)/;

type Listener = () => void;
const unauthorizedListeners = new Set<Listener>();

/** Subscribe to "session is gone" (401 on any call except auth/login). Returns unsubscribe. */
export function onUnauthorized(listener: Listener): () => void {
  unauthorizedListeners.add(listener);
  return () => unauthorizedListeners.delete(listener);
}

const LOGIN_PATH = '/api/auth/login';

/** `Retry-After` in seconds (a date form is not used by our server and is ignored). */
function retryAfterOf(res: Response): number | undefined {
  if (res.status !== 429) return undefined;
  const raw = res.headers.get('retry-after');
  return raw !== null && /^\d{1,5}$/.test(raw.trim()) ? Number(raw) : undefined;
}

async function readError(res: Response): Promise<ApiError> {
  try {
    const parsed = apiErrorSchema.parse(await res.json());
    const { code, message, details } = parsed.error;
    // A support session may not do this: say so plainly instead of the generic 403 text.
    if (code === 'impersonation_forbidden') {
      return new ApiError(res.status, code, t('impersonation.forbidden'), details);
    }
    // REQUIRE_VERIFIED_EMAIL: the notice with the "send again" button is shown (ADR 0028).
    if (code === EMAIL_NOT_VERIFIED_CODE) {
      if (typeof window !== 'undefined') window.dispatchEvent(new Event(EMAIL_NOT_VERIFIED_EVENT));
      return new ApiError(res.status, code, t('emailVerification.refused'), details);
    }
    if (code === 'branch_not_found' && typeof window !== 'undefined') {
      window.dispatchEvent(new Event(BRANCH_REFUSED_EVENT));
    }
    // A suspended, closed or not-started access: the cabinet is view-only (ADR 0021).
    if (code === 'option_disabled') {
      // A switched-off option: the menu is out of date, let it ask again (the tab then goes away).
      if (typeof window !== 'undefined') window.dispatchEvent(new Event(ACCESS_REFUSED_EVENT));
      return new ApiError(res.status, code, t('access.optionOff'), details);
    }
    if (code === 'access_suspended' || code === 'access_closed' || code === 'access_not_started') {
      // The access changed since the banner was loaded: let it ask again.
      if (typeof window !== 'undefined') window.dispatchEvent(new Event(ACCESS_REFUSED_EVENT));
      const key = code === 'access_not_started' ? 'access.refusedNotStarted' : 'access.refused';
      return new ApiError(res.status, code, t(key), details);
    }
    // 403 text is ours, not the server's: the UI contract is one fixed Ukrainian message.
    return new ApiError(
      res.status,
      code,
      res.status === 403 ? t('common.forbidden') : message,
      details,
      retryAfterOf(res),
    );
  } catch {
    return new ApiError(res.status, 'unknown', t('common.error'), undefined, retryAfterOf(res));
  }
}

/**
 * One entry point for the API: same-origin relative URL, cookie session, JSON in/out.
 * The browser sets Origin itself; nothing secret is handled in JS.
 */
export async function request<S extends z.ZodType | undefined = undefined>(
  method: Method,
  path: string,
  options: RequestOptions<S> = {},
): Promise<S extends z.ZodType ? z.infer<S> : undefined> {
  const headers = new Headers({ Accept: 'application/json' });
  const init: RequestInit = { method, headers, credentials: 'include' };
  if (method === 'GET') init.cache = 'no-store';
  if (activeBranchId && !options.allBranches && BRANCH_SCOPED.test(path))
    headers.set('X-Branch-Id', activeBranchId);
  if (options.file !== undefined) {
    headers.set('Content-Type', options.file.type || 'application/octet-stream');
    init.body = options.file;
  } else if (options.body !== undefined) {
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
    if (res.status === 401 && path !== LOGIN_PATH && !options.quiet401)
      unauthorizedListeners.forEach((l) => l());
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

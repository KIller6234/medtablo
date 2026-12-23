// THE way to protect a platform route: `{ onRequest: platformGuard('owner') }`. It runs before the
// body is read. Without roles it means every MVP role (owner, manager). A partner is let in only by
// a route that names it (ADR 0050); any other role of the data model is always 403.
import type { FastifyRequest } from 'fastify';
import { AppError } from '../http-errors.js';
import { platformCookieName } from './cookies.js';
import { PLATFORM_MVP_ROLES, type PlatformSignInRole, type PlatformUserView } from './roles.js';
import type { PlatformAuth } from './service.js';

declare module 'fastify' {
  interface FastifyInstance {
    platformAuth: PlatformAuth;
  }
  interface FastifyRequest {
    /** Set by platformGuard(). */
    platform: { user: PlatformUserView; sessionId: string } | null;
  }
}

const GUARDS = new WeakMap<object, readonly PlatformSignInRole[]>();

/** The roles of a hook made by platformGuard(), or undefined (the route table and its test). */
export const platformGuardRoles = (hook: unknown): readonly PlatformSignInRole[] | undefined =>
  typeof hook === 'function' ? GUARDS.get(hook) : undefined;

export function platformGuard(...roles: PlatformSignInRole[]) {
  const allowed: readonly PlatformSignInRole[] = roles.length > 0 ? roles : PLATFORM_MVP_ROLES;
  const hook = async (req: FastifyRequest): Promise<void> => {
    const token = req.cookies[platformCookieName(req.server.authConfig)];
    const found = token
      ? await req.server.platformAuth.authenticate(token)
      : ({ status: 'none' } as const);
    if (found.status === 'none') throw new AppError(401, 'unauthorized', 'Потрібна авторизація');
    if (found.status === 'forbidden' || !allowed.includes(found.user.role)) {
      throw new AppError(403, 'forbidden', 'Недостатньо прав');
    }
    req.platform = { user: found.user, sessionId: found.sessionId };
  };
  GUARDS.set(hook, allowed);
  return hook;
}

/**
 * For the sensitive actions (ADR 0038), AFTER platformGuard(): the session must carry a fresh
 * step-up, made by POST /auth/step-up with a new authenticator code. Without it: 403 step_up_required
 * and the body is never read. The stand-by is per session, so a stolen cookie of another session
 * does not inherit it.
 */
export const isStepUpHook = (hook: unknown): boolean => hook === requireStepUp;

export const requireStepUp = async (req: FastifyRequest): Promise<void> => {
  if (!req.platform) throw new AppError(401, 'unauthorized', 'Потрібна авторизація');
  if (!req.server.platformAuth.hasStepUp(req.platform.sessionId)) {
    throw new AppError(
      403,
      'step_up_required',
      'Підтвердіть дію кодом із застосунку-автентифікатора',
    );
  }
};

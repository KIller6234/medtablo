// THE way to protect a platform route: `{ onRequest: platformGuard('owner') }`. It runs before the
// body is read. Without roles = every MVP role; any other role of the data model is always 403.
import type { FastifyRequest } from 'fastify';
import { AppError } from '../http-errors.js';
import { platformCookieName } from './cookies.js';
import { PLATFORM_MVP_ROLES, type PlatformMvpRole, type PlatformUserView } from './roles.js';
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

const GUARDS = new WeakMap<object, readonly PlatformMvpRole[]>();

/** The roles of a hook made by platformGuard(), or undefined (the route table and its test). */
export const platformGuardRoles = (hook: unknown): readonly PlatformMvpRole[] | undefined =>
  typeof hook === 'function' ? GUARDS.get(hook) : undefined;

export function platformGuard(...roles: PlatformMvpRole[]) {
  const allowed = roles.length > 0 ? roles : PLATFORM_MVP_ROLES;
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

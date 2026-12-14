import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../http-errors.js';
import { sessionCookieName, setSessionCookie } from './cookies.js';
import { supportForbidden, supportVerdict } from './impersonation-policy.js';
import type { Role } from './service.js';

const unauthorized = () => new AppError(401, 'unauthorized', 'Потрібна авторизація');

/** Hook body: requires a valid session cookie; sets req.auth. Roles are checked on the server only. */
async function requireAuth(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const token = req.cookies[sessionCookieName(req.server.authConfig)];
  if (!token) throw unauthorized();
  const result = await req.server.authService.authenticate(token);
  if (!result) throw unauthorized();
  req.auth = { user: result.user, sessionId: result.sessionId, support: result.support };
  // A support session (ADR 0019) is refused every change that is not on the allowed list.
  if (result.support && supportVerdict(req.method, req.routeOptions.url ?? '') === 'forbidden') {
    throw supportForbidden();
  }
  if (result.renewed) {
    setSessionCookie(reply, req.server.authConfig, token, req.server.authService.maxAgeSec);
  }
}

/** The owner passes wherever an administrator does (ADR 0018); `guard('owner')` admits only them. */
const allows = (roles: Role[], role: Role): boolean =>
  roles.includes(role) || (role === 'owner' && roles.includes('admin'));

/** Hook factory: authenticated AND one of the given roles, otherwise 403. */
function requireRole(...roles: Role[]) {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    await requireAuth(req, reply);
    if (!req.auth || !allows(roles, req.auth.user.role)) {
      throw new AppError(403, 'forbidden', 'Недостатньо прав');
    }
  };
}

const GUARDS = new WeakSet<object>();

/** True for hooks produced by `guard()`: lets the route-table test prove no route is unguarded. */
export const isGuard = (hook: unknown): boolean => typeof hook === 'function' && GUARDS.has(hook);

/**
 * THE way to protect an admin route: returns an `onRequest` hook (runs before the body is read and
 * parsed, so an anonymous caller never makes the server buffer anything). No roles = any signed-in
 * user; otherwise one of the given roles. Use as `{ onRequest: guard('admin') }`; a route table test
 * fails for any non-public route registered without it.
 */
export function guard(...roles: Role[]) {
  const hook = roles.length > 0 ? requireRole(...roles) : requireAuth;
  // The wrapper exists only to give every guard() call a unique identity for `isGuard`.
  const wrapped = (req: FastifyRequest, reply: FastifyReply) => hook(req, reply);
  GUARDS.add(wrapped);
  return wrapped;
}

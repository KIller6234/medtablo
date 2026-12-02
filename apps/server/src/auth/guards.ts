import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../http-errors.js';
import { SESSION_COOKIE, setSessionCookie } from './cookies.js';
import type { Role } from './service.js';

const unauthorized = () => new AppError(401, 'unauthorized', 'Потрібна авторизація');

/** preHandler: requires a valid session cookie; sets req.auth. Roles are checked on the server only. */
export async function requireAuth(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const token = req.cookies[SESSION_COOKIE];
  if (!token) throw unauthorized();
  const result = await req.server.authService.authenticate(token);
  if (!result) throw unauthorized();
  req.auth = { user: result.user, sessionId: result.sessionId };
  if (result.renewed) {
    setSessionCookie(reply, req.server.authConfig, token, req.server.authService.maxAgeSec);
  }
}

/** preHandler factory: authenticated AND one of the given roles, otherwise 403. */
export function requireRole(...roles: Role[]) {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    await requireAuth(req, reply);
    if (!req.auth || !roles.includes(req.auth.user.role)) {
      throw new AppError(403, 'forbidden', 'Недостатньо прав');
    }
  };
}

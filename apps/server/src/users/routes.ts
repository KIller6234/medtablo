import {
  ownPasswordChangeSchema,
  userBranchesUpdateSchema,
  userCreateSchema,
  userPasswordResetSchema,
  userEmailUpdateSchema,
  userRoleUpdateSchema,
} from '@medtablo/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { setSessionCookie } from '../auth/cookies.js';
import { guard, tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import { AppError, validate } from '../http-errors.js';
import { maskEmail } from '../mail/index.js';
import { createEntitlements } from '../platform/entitlements/index.js';
import { FIRST_BRANCH_ORDER } from '../switcher/active-branch.js';
import { createLimiter, type ImportRateLimit } from '../user-limiter.js';
import {
  changeRole,
  createUser,
  deleteUser,
  listUsers,
  setBranches,
  setEmail,
  setPassword,
  transferOwnership,
} from './service.js';

const idParams = z.object({ id: z.string().min(1).max(64) });
const BODY_LIMIT = 4 * 1024;

export const DEFAULT_PASSWORD_RATE_LIMIT: ImportRateLimit = { max: 10, windowMs: 60_000 };

/**
 * Users (administrators, the owner included; the transfer of ownership is the owner's) and the own
 * password (every role). Journal rows carry the login and role,
 * never a password or a hash. Operations that hash a password share one per-user rate limit.
 */
export async function registerUserRoutes(
  app: FastifyInstance,
  db: PrismaClient,
  clientIp: (req: FastifyRequest) => string,
  rate: ImportRateLimit = DEFAULT_PASSWORD_RATE_LIMIT,
): Promise<void> {
  const limit = createLimiter(rate);
  const entitlements = createEntitlements({ db });
  const admin = { onRequest: guard('admin'), bodyLimit: BODY_LIMIT };
  const isSelf = (req: FastifyRequest, id: string) => req.auth!.user.id === id;

  app.get('/api/users', { onRequest: guard('admin') }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    return { items: await listUsers(tenantDb(req, db)) };
  });

  app.post('/api/users', admin, async (req, reply) => {
    limit(req);
    const body = validate(req).body(userCreateSchema);
    const { organizationId } = req.auth!.user;
    const user = await createUser(tenantDb(req, db), organizationId, body, entitlements);
    req.audit = {
      entity: 'user',
      entityId: user.id,
      details: {
        login: user.login,
        role: user.role,
        ...(user.branchIds?.length ? { branchIds: user.branchIds } : {}),
      },
    };
    return reply.status(201).send(user);
  });

  app.patch('/api/users/:id', admin, async (req) => {
    const { id } = validate(req).params(idParams);
    const { role } = validate(req).body(userRoleUpdateSchema);
    if (isSelf(req, id)) {
      throw new AppError(
        409,
        'self_role',
        'Власну роль змінити не можна: попросіть іншого адміністратора',
      );
    }
    const { user, from, changed } = await changeRole(tenantDb(req, db), id, role);
    req.audit = changed
      ? {
          entity: 'user',
          entityId: id,
          action: 'role_change',
          details: { login: user.login, role: { from, to: role } },
        }
      : { skip: true };
    return user;
  });

  // КК-6: the branches of the clinic to choose from (independent of the header switcher).
  app.get('/api/branches', { onRequest: guard('admin') }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const items = await tenantDb(req, db).branch.findMany({
      orderBy: FIRST_BRANCH_ORDER,
      select: { id: true, name: true },
      take: 200,
    });
    return { items };
  });

  app.put('/api/users/:id/branches', admin, async (req) => {
    const { id } = validate(req).params(idParams);
    const { branchIds } = validate(req).body(userBranchesUpdateSchema);
    const { user, from, changed } = await setBranches(tenantDb(req, db), id, branchIds);
    req.audit = changed
      ? {
          entity: 'user',
          entityId: id,
          action: 'branches_change',
          details: { login: user.login, branchIds: { from, to: user.branchIds } },
        }
      : { skip: true };
    return user;
  });

  app.put('/api/users/:id/email', admin, async (req) => {
    limit(req);
    const { id } = validate(req).params(idParams);
    const { email, currentPassword } = validate(req).body(userEmailUpdateSchema);
    const { user: actor } = req.auth!;
    const { user, changed } = await setEmail(tenantDb(req, db), id, email, actor, async () => {
      if (!currentPassword) throw new AppError(403, 'wrong_password', 'Невірний поточний пароль');
      await app.authService.confirmOwnPassword(actor, currentPassword, clientIp(req));
    });
    req.audit = {
      entity: 'user',
      entityId: id,
      action: 'email_change',
      details: { login: user.login, email: email ? maskEmail(email) : null },
    };
    // The new address gets its confirmation link, within the mail budget of the user; a refused or
    // failed mail does not undo the change, and the answer says what happened (ADR 0028).
    const mail =
      changed && email
        ? (
            await app.emailVerification.issue(
              { id, organizationId: actor.organizationId, login: user.login },
              email,
              clientIp(req),
            )
          ).status
        : 'none';
    return { ...user, verificationMail: mail };
  });

  app.put('/api/users/:id/password', admin, async (req, reply) => {
    limit(req);
    const { id } = validate(req).params(idParams);
    const { password } = validate(req).body(userPasswordResetSchema);
    // The own password needs the current one: only POST /api/account/password changes it.
    if (isSelf(req, id)) {
      throw new AppError(409, 'self_password', 'Власний пароль змініть кнопкою «Змінити пароль»');
    }
    // Refuses the owner (the server CLI is the owner's way back in, reset-password.ts).
    const user = await setPassword(tenantDb(req, db), id, password);
    req.audit = {
      entity: 'user',
      entityId: id,
      action: 'password_reset',
      details: { login: user.login },
    };
    return reply.status(204).send();
  });

  app.post(
    '/api/users/:id/transfer-ownership',
    { onRequest: guard('owner'), bodyLimit: BODY_LIMIT },
    async (req) => {
      const { id } = validate(req).params(idParams);
      const user = await transferOwnership(tenantDb(req, db), req.auth!.user.id, id);
      req.audit = {
        entity: 'user',
        entityId: id,
        action: 'ownership_transfer',
        details: { login: user.login },
      };
      return user;
    },
  );

  app.delete('/api/users/:id', { onRequest: guard('admin') }, async (req, reply) => {
    const { id } = validate(req).params(idParams);
    if (isSelf(req, id)) {
      throw new AppError(409, 'self_delete', 'Не можна видалити власний обліковий запис');
    }
    const user = await deleteUser(tenantDb(req, db), id);
    req.audit = {
      entity: 'user',
      entityId: id,
      details: { login: user.login, role: user.role },
    };
    return reply.status(204).send();
  });

  app.post(
    '/api/account/password',
    { onRequest: guard(), bodyLimit: BODY_LIMIT },
    async (req, reply) => {
      limit(req);
      const { currentPassword, newPassword } = validate(req).body(ownPasswordChangeSchema);
      const { user } = req.auth!;
      if (newPassword === currentPassword || newPassword.toLowerCase() === user.login) {
        throw new AppError(
          400,
          'same_password',
          'Новий пароль має відрізнятися від поточного пароля та від логіна',
        );
      }
      const token = await app.authService.changeOwnPassword(
        user,
        currentPassword,
        newPassword,
        clientIp(req),
      );
      setSessionCookie(reply, app.authConfig, token, app.authService.maxAgeSec);
      req.audit = { entity: 'account', entityId: user.id, action: 'password_change' };
      return reply.status(204).send();
    },
  );
}

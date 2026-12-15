// REQUIRE_VERIFIED_EMAIL (ADR 0028): ONE hook, default-deny. A signed-in user whose e-mail is not
// confirmed may only confirm it or sign out; every other request of the cabinet gets 403
// `email_not_verified`, before the body is read, whatever the role (no admin bypass). A new route is
// closed until it is named in OPEN. Screens, the player and the platform have no cabinet user here,
// and a support session (platform staff acting as the owner) owns no mailbox.
import type { FastifyInstance } from 'fastify';
import type { Config } from '../config.js';
import type { PrismaClient } from '../db.js';
import { AppError } from '../http-errors.js';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';

/** Explicit list; `PUT /api/users/:id/email` is open only for the user's OWN id (checked below). */
export const EMAIL_GATE_OPEN: ReadonlySet<string> = new Set([
  'POST /api/auth/logout',
  'GET /api/auth/me',
  'POST /api/account/email-verification/resend',
  'POST /api/auth/impersonation/end',
]);
const OWN_EMAIL_ROUTE = 'PUT /api/users/:id/email';

export function registerEmailVerifiedGate(
  app: FastifyInstance,
  deps: { config: Pick<Config, 'requireVerifiedEmail'>; db: PrismaClient },
): void {
  if (!deps.config.requireVerifiedEmail) return;
  app.addHook('preParsing', async (req, _reply, payload) => {
    if (!req.auth || req.auth.support) return payload;
    const route = `${req.method} ${req.routeOptions.url ?? ''}`;
    if (EMAIL_GATE_OPEN.has(route)) return payload;
    const { user } = req.auth;
    if (route === OWN_EMAIL_ROUTE && (req.params as { id?: string }).id === user.id) return payload;
    const row = await forOrganization(deps.db, user.organizationId, NOOP_HOOKS).user.findFirst({
      where: { id: user.id },
      select: { emailVerifiedAt: true },
    });
    if (row?.emailVerifiedAt) return payload;
    throw new AppError(
      403,
      'email_not_verified',
      'Підтвердіть пошту: відкрийте посилання з листа або запросіть новий лист',
    );
  });
}

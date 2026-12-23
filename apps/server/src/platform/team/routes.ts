// СА-11: the team routes. The platform owner only; every change needs a fresh step-up (ADR 0038)
// and a reason. The setup link is mailed to the person; without a delivered letter it is answered
// once to the owner.
import { UNSAFE_TEXT_ERROR, UNSAFE_TEXT_RE } from '@medtablo/shared';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { validate } from '../../http-errors.js';
import { reasonSchema } from '../audit.js';
import { platformGuard, requireStepUp } from '../guard.js';
import type { PlatformModule } from '../modules.js';
import { PLATFORM_MVP_ROLES, type PlatformMvpRole } from '../roles.js';
import { setupUrlOf } from '../setup/link.js';
import { createDeliver, noStore } from './deliver.js';
import {
  addMember,
  changeRole,
  disableMember,
  enableMember,
  listTeam,
  resetMember,
  type TeamChange,
} from './service.js';

const BODY_LIMIT = 4 * 1024;

const role = z.enum(PLATFORM_MVP_ROLES as [PlatformMvpRole, ...PlatformMvpRole[]]);
const idParams = z.object({
  id: z
    .string()
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/),
});
const addBody = z
  .object({
    email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
    name: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .refine((v) => !UNSAFE_TEXT_RE.test(v), UNSAFE_TEXT_ERROR),
    role,
    reason: reasonSchema,
  })
  .strict();
const roleBody = z.object({ role, reason: reasonSchema }).strict();
const reasonBody = z.object({ reason: reasonSchema }).strict();

export const teamModule: PlatformModule = (scope, { config, db, clock, clientIp }) => {
  const owner = platformGuard('owner');
  const change = { onRequest: [owner, requireStepUp], bodyLimit: BODY_LIMIT, onSend: noStore };
  const who = (req: FastifyRequest, reason: string): TeamChange => ({
    actor: req.platform!.user,
    ip: clientIp(req),
    reason,
  });
  const now = () => new Date(clock());
  /** Read before anything changes: without an address for the link nothing is done. */
  const setupPage = () => setupUrlOf(config, process.env.PLATFORM_SETUP_URL?.trim());

  const deliver = createDeliver(scope, db, clock);

  scope.get('/team', { onRequest: owner, onSend: noStore }, async (req) => ({
    selfId: req.platform!.user.id,
    items: await listTeam(db, now()),
  }));

  scope.post('/team', change, async (req, reply) => {
    const { reason, ...input } = validate(req).body(addBody);
    const page = setupPage();
    const { user, ticket } = await addMember(db, now(), who(req, reason), input);
    return reply.status(201).send(await deliver(req, page, user, ticket));
  });

  scope.patch('/team/:id/role', change, async (req) => {
    const { id } = validate(req).params(idParams);
    const body = validate(req).body(roleBody);
    const page = setupPage();
    const { user, ticket } = await changeRole(db, now(), who(req, body.reason), id, body.role);
    return ticket ? deliver(req, page, user, ticket) : { user };
  });

  scope.post('/team/:id/disable', change, async (req) => {
    const { id } = validate(req).params(idParams);
    const { reason } = validate(req).body(reasonBody);
    return { user: await disableMember(db, now(), who(req, reason), id) };
  });

  scope.post('/team/:id/enable', change, async (req) => {
    const { id } = validate(req).params(idParams);
    const { reason } = validate(req).body(reasonBody);
    return { user: await enableMember(db, now(), who(req, reason), id) };
  });

  scope.post('/team/:id/reset', change, async (req) => {
    const { id } = validate(req).params(idParams);
    const { reason } = validate(req).body(reasonBody);
    const page = setupPage();
    const { user, ticket } = await resetMember(db, now(), who(req, reason), id);
    return deliver(req, page, user, ticket);
  });
};

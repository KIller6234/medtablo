// /api/platform/clients (СА-2, ДП-2, ДП-3, ДП-8, ДП-11): the owner and the manager (ADR 0017).
import type { FastifyRequest } from 'fastify';
import { accessChanged } from '../../access-mode-options.js';
import { validate } from '../../http-errors.js';
import { platformGuard } from '../guard.js';
import type { PlatformModule } from '../modules.js';
import { changeStatus, extendAccess, grantAccess } from './access.js';
import type { Change } from './context.js';
import { inviteOwner, revokeOwnerInvitation } from './owner-invitation.js';
import * as s from './schemas.js';
import * as clients from './service.js';

const BODY_LIMIT = 16 * 1024;

export const clientsModule: PlatformModule = (scope, { config, db, clock, clientIp }) => {
  const read = { onRequest: platformGuard('owner', 'manager') };
  const write = { onRequest: platformGuard('owner', 'manager'), bodyLimit: BODY_LIMIT };
  const by = (req: FastifyRequest, reason: string): Change => ({
    actor: req.platform!.user,
    ip: clientIp(req),
    reason,
  });

  scope.get('/clients', read, async (req) =>
    clients.listClients(db, validate(req).query(s.listQuery)),
  );

  scope.get('/clients/options', read, async () => clients.formOptions(db, clock()));

  scope.post('/clients', write, async (req, reply) => {
    const body = validate(req).body(s.createClientBody);
    return reply.status(201).send(await clients.createClient(db, by(req, body.reason), body));
  });

  scope.get('/clients/:id', read, async (req) => {
    const { id } = validate(req).params(s.clientParams);
    return clients.clientCard(db, id, config.publicUrl);
  });

  scope.get('/clients/:id/history', read, async (req) => {
    const { id } = validate(req).params(s.clientParams);
    return clients.clientHistory(db, id, validate(req).query(s.historyQuery).page);
  });

  scope.patch('/clients/:id/limits', write, async (req) => {
    const { id } = validate(req).params(s.clientParams);
    const body = validate(req).body(s.limitsBody);
    await clients.setLimits(db, by(req, body.reason), id, body);
    return { ok: true };
  });

  scope.post('/clients/:id/branches', write, async (req, reply) => {
    const { id } = validate(req).params(s.clientParams);
    const body = validate(req).body(s.branchBody);
    const made = await clients.createBranch(db, clock, by(req, body.reason), id, body);
    return reply.status(201).send(made);
  });

  scope.patch('/clients/:id/branches/:branchId', write, async (req) => {
    const { id, branchId } = validate(req).params(s.branchParams);
    const body = validate(req).body(s.branchBody);
    await clients.updateBranch(db, by(req, body.reason), id, branchId, body);
    return { ok: true };
  });

  scope.post('/clients/:id/owner', write, async (req) => {
    const { id } = validate(req).params(s.clientParams);
    const { userId, reason } = validate(req).body(s.ownerBody);
    await clients.appointOwner(db, by(req, reason), id, userId);
    return { ok: true };
  });

  scope.post('/clients/:id/owner-invitation', write, async (req, reply) => {
    const { id } = validate(req).params(s.clientParams);
    const { email, reason } = validate(req).body(s.ownerInvitationBody);
    const issued = await inviteOwner(
      {
        db,
        config,
        transport: scope.mailTransport,
        recipients: scope.invitationRecipients,
        log: req.log,
      },
      new Date(clock()),
      by(req, reason),
      id,
      email,
    );
    return reply.status(201).send(issued);
  });

  scope.delete('/clients/:id/owner-invitation', write, async (req, reply) => {
    const { id } = validate(req).params(s.clientParams);
    const { reason } = validate(req).body(s.reasonBody);
    await revokeOwnerInvitation(db, new Date(clock()), by(req, reason), id);
    return reply.status(204).send();
  });

  scope.post('/clients/:id/entitlements', write, async (req, reply) => {
    const { id } = validate(req).params(s.clientParams);
    const body = validate(req).body(s.grantBody);
    const made = await grantAccess(db, clock, by(req, body.reason), id, body);
    await accessChanged(scope, id);
    return reply.status(201).send(made);
  });

  scope.post('/clients/:id/entitlements/:entitlementId/status', write, async (req) => {
    const { id, entitlementId } = validate(req).params(s.accessParams);
    const { status, reason } = validate(req).body(s.statusBody);
    await changeStatus(db, by(req, reason), id, entitlementId, status, clock);
    await accessChanged(scope, id);
    return { ok: true };
  });

  scope.post('/clients/:id/entitlements/:entitlementId/extend', write, async (req) => {
    const { id, entitlementId } = validate(req).params(s.accessParams);
    const body = validate(req).body(s.extendBody);
    const out = await extendAccess(db, clock, by(req, body.reason), id, entitlementId, body);
    await accessChanged(scope, id);
    return out;
  });
};

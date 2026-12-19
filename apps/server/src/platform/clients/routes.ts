// /api/platform/clients (СА-2, ДП-2, ДП-3, ДП-8, ДП-11): the owner and the manager (ADR 0017).
import type { FastifyRequest } from 'fastify';
import { accessChanged } from '../../access-mode-options.js';
import { ipBucketKey } from '../../client-ip.js';
import { AppError, validate } from '../../http-errors.js';
import { platformGuard, requireStepUp } from '../guard.js';
import type { PlatformModule } from '../modules.js';
import { bulkExtend } from './bulk-extend.js';
import { changeStatus, extendAccess, grantAccess } from './access.js';
import type { Change } from './context.js';
import { deleteClient } from './delete.js';
import { inviteOwner, revokeOwnerInvitation } from './owner-invitation.js';
import * as s from './schemas.js';
import * as clients from './service.js';

const BODY_LIMIT = 16 * 1024;
/** 200 ids and a reason fit in 32 KB; a bulk change is rarer and dearer than the rest. */
const BULK_BODY_LIMIT = 32 * 1024;
const BULK_DEFAULT = { max: 10, timeWindowMs: 60_000 };

export const clientsModule: PlatformModule = (
  scope,
  { config, db, clock, clientIp, bulkRateLimit },
) => {
  const bulk = bulkRateLimit ?? BULK_DEFAULT;
  const read = { onRequest: platformGuard('owner', 'manager') };
  const write = { onRequest: platformGuard('owner', 'manager'), bodyLimit: BODY_LIMIT };
  /** Owner changes need a fresh authenticator code (ADR 0038). */
  const stepped = (o: typeof write) => ({
    ...o,
    onRequest: [o.onRequest, requireStepUp],
  });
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
    return clients.clientCard(db, id, config);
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

  scope.post('/clients/:id/owner', stepped(write), async (req) => {
    const { id } = validate(req).params(s.clientParams);
    const { userId, reason } = validate(req).body(s.ownerBody);
    await clients.appointOwner(db, by(req, reason), id, userId);
    return { ok: true };
  });

  scope.post('/clients/:id/owner-invitation', stepped(write), async (req, reply) => {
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
    scope.accessNotifier.statusChanged(id, entitlementId);
    return { ok: true };
  });

  // `closed` is final and switches the air-raid warning off on every board of the clinic (ДП-5):
  // owner only, the exact name of the client in the body, a fresh authenticator code. The guard runs
  // first, so a manager is refused before anything is read.
  scope.post(
    '/clients/:id/entitlements/:entitlementId/close',
    { onRequest: [platformGuard('owner'), requireStepUp], bodyLimit: BODY_LIMIT },
    async (req) => {
      const { id, entitlementId } = validate(req).params(s.accessParams);
      const { confirmName, reason } = validate(req).body(s.closeBody);
      await changeStatus(db, by(req, reason), id, entitlementId, 'closed', clock, confirmName);
      await accessChanged(scope, id);
      scope.accessNotifier.statusChanged(id, entitlementId);
      return { ok: true };
    },
  );

  scope.post('/clients/:id/entitlements/:entitlementId/extend', write, async (req) => {
    const { id, entitlementId } = validate(req).params(s.accessParams);
    const body = validate(req).body(s.extendBody);
    const out = await extendAccess(db, clock, by(req, body.reason), id, entitlementId, body);
    await accessChanged(scope, id);
    return out;
  });

  // Owner only: one request changes the access of up to 200 clients. Two limits besides the global
  // one of the platform: per IP BEFORE the guard (so 401 and 403 are counted too; a route-level
  // `config.rateLimit` would run after the guard), and per user after it. createRateLimit() does
  // not use the "already ran" flag that the global limiter sets, so the three stack.
  const window = { max: bulk.max, timeWindow: bulk.timeWindowMs };
  const perIp = scope.createRateLimit(window);
  const perUser = scope.createRateLimit({
    ...window,
    keyGenerator: (req) => req.platform?.user.id ?? ipBucketKey(clientIp(req)),
  });
  const limit = (check: typeof perIp) => async (req: FastifyRequest) => {
    const result = await check(req);
    if (!result.isAllowed && result.isExceeded) {
      throw new AppError(429, 'too_many_requests', 'Забагато запитів, спробуйте пізніше');
    }
  };
  // Soft delete: the owner only, the typed name and a fresh code, limited like the bulk change.
  const deletePerIp = scope.createRateLimit(window);
  const deletePerUser = scope.createRateLimit({
    ...window,
    keyGenerator: (req) => req.platform?.user.id ?? ipBucketKey(clientIp(req)),
  });
  scope.post(
    '/clients/:id/delete',
    {
      onRequest: [limit(deletePerIp), platformGuard('owner'), limit(deletePerUser), requireStepUp],
      bodyLimit: BODY_LIMIT,
    },
    async (req) => {
      const { id } = validate(req).params(s.clientParams);
      const { confirmName, reason } = validate(req).body(s.closeBody);
      const screens = await deleteClient(db, clock, by(req, reason), id, confirmName);
      // After the commit the database already refuses every token; this drops what the process
      // remembers. A failure must not turn a done change into an error.
      try {
        for (const screen of screens) scope.screenControl.revoked(screen.id, screen.oldHash);
        scope.realtime.closeOrganization(id);
        await accessChanged(scope, id);
      } catch (err) {
        req.log.error(
          { err: (err as Error).name, organizationId: id },
          'client delete: in-memory step failed',
        );
      }
      return { ok: true };
    },
  );

  scope.post(
    '/entitlements/bulk-extend',
    {
      onRequest: [limit(perIp), platformGuard('owner'), limit(perUser), requireStepUp],
      bodyLimit: BULK_BODY_LIMIT,
    },
    async (req) => {
      const body = validate(req).body(s.bulkExtendBody);
      return bulkExtend(db, clock, by(req, body.reason), body, (id) => accessChanged(scope, id));
    },
  );
};

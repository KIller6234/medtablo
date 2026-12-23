// /api/platform/partners (СА-10, the platform side) and /api/platform/partner (ДП-10, the partner's
// own cabinet), ADR 0050. Roles: see the table of the ADR; the route table test lists every route.
import type { FastifyRequest } from 'fastify';
import { accessChanged } from '../../access-mode-options.js';
import { validate } from '../../http-errors.js';
import { platformGuard, requireStepUp } from '../guard.js';
import type { Change } from '../clients/context.js';
import { setupUrlOf } from '../setup/link.js';
import { createDeliver, noStore } from '../team/deliver.js';
import type { PlatformModule } from '../modules.js';
import * as clients from '../clients/schemas.js';
import { PARTNER_LIMITS, partnerHooks, partnerIdOf } from './access.js';
import {
  allPartnersReport,
  cancelAccrual,
  createAccrual,
  listAccruals,
  listOwnAccruals,
  markPaid,
  partnerReport,
} from './accruals.js';
import { createPartnerInviteLimiter } from './invitation-limits.js';
import * as own from './own.js';
import * as svc from './service.js';
import * as s from './schemas.js';
import {
  addPartnerUser,
  disablePartnerUser,
  enablePartnerUser,
  resetPartnerUser,
} from './users.js';

const BODY_LIMIT = 16 * 1024;

export const partnersModule: PlatformModule = (
  scope,
  { config, db, clock, clientIp, partnerRateLimit },
) => {
  const limits = partnerRateLimit ?? PARTNER_LIMITS;
  const now = () => new Date(clock());
  const by = (req: FastifyRequest, reason: string): Change => ({
    actor: req.platform!.user,
    ip: clientIp(req),
    reason,
  });
  const deliver = createDeliver(scope, db, clock);
  const partnerInvites = createPartnerInviteLimiter(clock);
  const staff = { onRequest: platformGuard('owner', 'manager') };
  // What sets money terms or moves a client between sellers (quota, scheme, accruals, assignment)
  // needs a fresh authenticator code even from a manager (audit of ADR 0050).
  const staffWrite = {
    onRequest: [platformGuard('owner', 'manager'), requireStepUp],
    bodyLimit: BODY_LIMIT,
  };
  const ownerStepUp = {
    onRequest: [platformGuard('owner'), requireStepUp],
    bodyLimit: BODY_LIMIT,
  };

  // ---- the platform side --------------------------------------------------------------------------
  scope.get('/partners', staff, async (req) =>
    svc.listPartners(db, validate(req).query(s.listQuery)),
  );
  scope.get('/partners/options', staff, async () => svc.partnerOptions(db));
  scope.get('/partners/report', staff, async (req) =>
    allPartnersReport(db, validate(req).query(s.reportQuery)),
  );

  scope.post('/partners', staffWrite, async (req, reply) => {
    const body = validate(req).body(s.createPartnerBody);
    return reply.status(201).send(await svc.createPartner(db, by(req, body.reason), body));
  });

  scope.get('/partners/:id', staff, async (req) => {
    const { id } = validate(req).params(s.partnerParams);
    return svc.partnerCard(db, id);
  });

  scope.patch('/partners/:id', staffWrite, async (req) => {
    const { id } = validate(req).params(s.partnerParams);
    const body = validate(req).body(s.updatePartnerBody);
    await svc.updatePartner(db, by(req, body.reason), id, body);
    return { ok: true };
  });

  scope.post('/partners/:id/suspend', ownerStepUp, async (req) => {
    const { id } = validate(req).params(s.partnerParams);
    const { reason } = validate(req).body(s.reasonBody);
    await svc.suspendPartner(db, by(req, reason), id, now());
    return { ok: true };
  });

  scope.post('/partners/:id/restore', ownerStepUp, async (req) => {
    const { id } = validate(req).params(s.partnerParams);
    const { reason } = validate(req).body(s.reasonBody);
    await svc.restorePartner(db, by(req, reason), id);
    return { ok: true };
  });

  scope.post('/partners/:id/delete', ownerStepUp, async (req) => {
    const { id } = validate(req).params(s.partnerParams);
    const { reason } = validate(req).body(s.reasonBody);
    await svc.deletePartner(db, by(req, reason), id);
    return { ok: true };
  });

  // The seller of a client: the platform's decision, not limited by the quota.
  scope.post('/clients/:id/partner', staffWrite, async (req) => {
    const { id } = validate(req).params(clients.clientParams);
    const body = validate(req).body(s.assignBody.omit({ clientId: true }));
    await svc.assignClient(db, by(req, body.reason), id, body.partnerId);
    return { ok: true };
  });

  const noStoreOwner = { ...ownerStepUp, onSend: noStore };
  const setupPage = () => setupUrlOf(config, process.env.PLATFORM_SETUP_URL?.trim());

  scope.post('/partners/:id/users', noStoreOwner, async (req, reply) => {
    const { id } = validate(req).params(s.partnerParams);
    const { reason, ...input } = validate(req).body(s.addUserBody);
    const page = setupPage();
    const { user, ticket } = await addPartnerUser(db, now(), by(req, reason), id, input);
    return reply.status(201).send(await deliver(req, page, user, ticket));
  });

  scope.post('/partners/:id/users/:userId/disable', ownerStepUp, async (req) => {
    const { id, userId } = validate(req).params(s.partnerUserParams);
    const { reason } = validate(req).body(s.reasonBody);
    return { user: await disablePartnerUser(db, now(), by(req, reason), id, userId) };
  });

  scope.post('/partners/:id/users/:userId/enable', ownerStepUp, async (req) => {
    const { id, userId } = validate(req).params(s.partnerUserParams);
    const { reason } = validate(req).body(s.reasonBody);
    return { user: await enablePartnerUser(db, by(req, reason), id, userId) };
  });

  scope.post('/partners/:id/users/:userId/reset', noStoreOwner, async (req) => {
    const { id, userId } = validate(req).params(s.partnerUserParams);
    const { reason } = validate(req).body(s.reasonBody);
    const page = setupPage();
    const { user, ticket } = await resetPartnerUser(db, now(), by(req, reason), id, userId);
    return deliver(req, page, user, ticket);
  });

  scope.get('/partners/:id/accruals', staff, async (req) => {
    const { id } = validate(req).params(s.partnerParams);
    await svc.findPartner(db, id);
    return listAccruals(db, id, validate(req).query(s.accrualListQuery));
  });

  scope.get('/partners/:id/report', staff, async (req) => {
    const { id } = validate(req).params(s.partnerParams);
    await svc.findPartner(db, id);
    return partnerReport(db, id, validate(req).query(s.reportQuery));
  });

  scope.post('/partners/:id/accruals', staffWrite, async (req, reply) => {
    const { id } = validate(req).params(s.partnerParams);
    const body = validate(req).body(s.accrualBody);
    return reply.status(201).send(await createAccrual(db, clock, by(req, body.reason), id, body));
  });

  scope.post('/partners/:id/accruals/:accrualId/paid', ownerStepUp, async (req) => {
    const { id, accrualId } = validate(req).params(s.accrualParams);
    const { reason } = validate(req).body(s.reasonBody);
    await markPaid(db, by(req, reason), now(), id, accrualId);
    return { ok: true };
  });

  scope.post('/partners/:id/accruals/:accrualId/cancel', ownerStepUp, async (req) => {
    const { id, accrualId } = validate(req).params(s.accrualParams);
    const { reason } = validate(req).body(s.reasonBody);
    await cancelAccrual(db, by(req, reason), now(), id, accrualId);
    return { ok: true };
  });

  // ---- the partner's own cabinet ------------------------------------------------------------------
  const read = { onRequest: partnerHooks(scope, db, limits, 'read', clientIp), onSend: noStore };
  const write = {
    onRequest: partnerHooks(scope, db, limits, 'write', clientIp),
    bodyLimit: BODY_LIMIT,
  };
  const writeStepUp = { ...write, onRequest: [...write.onRequest, requireStepUp] };

  scope.get('/partner/overview', read, async (req) => own.overview(db, partnerIdOf(req)));

  scope.get('/partner/clients/options', read, async () => own.options(db, clock()));

  scope.get('/partner/clients', read, async (req) =>
    own.listClients(db, partnerIdOf(req), validate(req).query(s.partnerClientsQuery)),
  );

  scope.get('/partner/clients/:id', read, async (req) => {
    const { id } = validate(req).params(s.clientParams);
    return own.clientCard(db, partnerIdOf(req), id);
  });

  scope.post('/partner/clients', write, async (req, reply) => {
    const body = validate(req).body(s.partnerCreateClientBody);
    return reply
      .status(201)
      .send(await own.createOwnClient(db, by(req, body.reason), partnerIdOf(req), body));
  });

  scope.post('/partner/clients/:id/entitlements', write, async (req, reply) => {
    const { id } = validate(req).params(s.clientParams);
    const body = validate(req).body(s.partnerGrantBody);
    const made = await own.grantOwn(db, clock, by(req, body.reason), partnerIdOf(req), id, body);
    await accessChanged(scope, id);
    return reply.status(201).send(made);
  });

  scope.post('/partner/clients/:id/owner-invitation', writeStepUp, async (req, reply) => {
    const { id } = validate(req).params(s.clientParams);
    const { email, reason } = validate(req).body(s.partnerOwnerInvitationBody);
    const issued = await own.inviteClinicOwner(
      db,
      {
        config,
        transport: scope.mailTransport,
        recipients: scope.invitationRecipients,
        partnerInvites,
        log: req.log,
      },
      now(),
      by(req, reason),
      partnerIdOf(req),
      id,
      email,
    );
    return reply.status(201).send(issued);
  });

  scope.get('/partner/accruals', read, async (req) =>
    listOwnAccruals(db, partnerIdOf(req), validate(req).query(s.accrualListQuery)),
  );

  scope.get('/partner/report', read, async (req) =>
    partnerReport(db, partnerIdOf(req), validate(req).query(s.reportQuery)),
  );
};

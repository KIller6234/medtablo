import {
  screenPairPreviewSchema,
  screenPairSchema,
  screenPatchSchema,
  CULTURE_PRODUCT,
  EDU_PRODUCT,
  SPORT_PRODUCT,
  TRANSPORT_PRODUCT,
  type ScreenPatch,
} from '@medtablo/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { guard, tenantDb } from '../auth/index.js';
import type { ClientIpResolver } from '../client-ip.js';
import type { PrismaClient } from '../db.js';
import { AppError, validate } from '../http-errors.js';
import type { KnownTokens } from './known-tokens.js';
import type { Liveness } from './liveness.js';
import type { PairService } from './pair-service.js';
import { SCREEN_SELECT, presentScreen } from './present.js';
import { assertProductAccess } from '../education/access.js';
import type { Entitlements } from '../platform/entitlements/index.js';
import { patchScreen, screenNotFound, screenWhere, unpairScreen } from './screen-service.js';
import { FIRST_BRANCH_ORDER, userBranchScope } from '../switcher/active-branch.js';

const SECTOR_TARGETS = [
  { template: 'education', field: 'eduGroupId', product: EDU_PRODUCT },
  { template: 'sport', field: 'sportVenueId', product: SPORT_PRODUCT },
  { template: 'culture', field: 'cultureVenueId', product: CULTURE_PRODUCT },
  { template: 'transport', field: 'transportStopId', product: TRANSPORT_PRODUCT },
] as const;

/** The branch of the row a screen is bound to; null when the row is not found (the write answers 404 itself). */
function targetBranch(
  scoped: ReturnType<typeof tenantDb>,
  template: (typeof SECTOR_TARGETS)[number]['template'],
  id: string,
): Promise<{ branchId: string | null } | null> {
  const where = { id };
  const select = { branchId: true } as const;
  switch (template) {
    case 'education':
      return scoped.eduGroup.findFirst({ where, select });
    case 'sport':
      return scoped.sportVenue.findFirst({ where, select });
    case 'culture':
      return scoped.cultureVenue.findFirst({ where, select });
    case 'transport':
      return scoped.transportStop.findFirst({ where, select });
  }
}

const idParam = z.object({ id: z.string().min(1).max(64) });

export interface AdminRouteDeps {
  db: PrismaClient;
  service: PairService;
  liveness: Liveness;
  clock: () => number;
  clientIp: ClientIpResolver;
  /** Hashes of tokens seen succeed: a deleted screen's token counts as unknown again. */
  known: KnownTokens;
  /** Access of the product `education`: binding a screen to its board needs it (ADR 0051). */
  entitlements: Entitlements;
}

/**
 * Failed code entries leave a trace for the operator (not in the audit journal: it records
 * changes). Never the code, never IPs: who (user, organization) and how it ended.
 */
async function logRejected<T>(req: FastifyRequest, run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (
      e instanceof AppError &&
      (e.code === 'pair_code_invalid' || e.code === 'pair_rate_limited')
    ) {
      const outcome = e.code === 'pair_code_invalid' ? 'pair_code_rejected' : 'pair_rate_limited';
      req.log.warn(
        { userId: req.auth!.user.id, organizationId: req.auth!.user.organizationId, outcome },
        'pair code attempt',
      );
    }
    throw e;
  }
}

/** Admin side of the screens (ADR 0005 section 4): session cookie only, viewer reads. */
export function registerScreenAdminRoutes(app: FastifyInstance, d: AdminRouteDeps): void {
  const write = { onRequest: guard('admin', 'editor') };
  const actor = (req: Parameters<typeof tenantDb>[0]) => ({
    id: req.auth!.user.id,
    organizationId: req.auth!.user.organizationId,
  });

  app.get('/api/screens', { onRequest: guard() }, async (req) => {
    const scoped = tenantDb(req, d.db);
    const rows = await scoped.screen.findMany({
      where: await screenWhere(scoped, await userBranchScope(req, scoped)),
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: SCREEN_SELECT,
    });
    const now = d.clock();
    return {
      items: rows.map((r) => presentScreen(r, d.liveness, now)),
      serverTime: new Date(now).toISOString(),
    };
  });

  app.post('/api/screens/pair/preview', write, async (req) => {
    const { code } = validate(req).body(screenPairPreviewSchema);
    req.audit = { skip: true }; // a read: the code is not consumed
    return logRejected(req, () => d.service.preview(actor(req), code, d.clientIp(req)));
  });

  app.post('/api/screens/pair', write, async (req, reply) => {
    const body = validate(req).body(screenPairSchema);
    const scope = await userBranchScope(req, tenantDb(req, d.db));
    const screen = await logRejected(req, () =>
      d.service.pair(actor(req), body, req.server.changes.hooksFor(req), scope),
    );
    // Never the code, the token or the name: only the floor.
    req.audit = {
      entity: 'screen',
      action: 'pair',
      entityId: screen.id,
      details: { floorId: screen.floorId },
    };
    return reply.status(201).send(presentScreen(screen, d.liveness, d.clock()));
  });

  app.patch('/api/screens/:id', write, async (req) => {
    const { id } = validate(req).params(idParam);
    const body: ScreenPatch = validate(req).body(screenPatchSchema);
    const scoped = tenantDb(req, d.db);
    const scope = await userBranchScope(req, scoped);
    // Binding a screen to a sector board is a write of that product (no access: 403), and the tariff may cover
    // only some branches: the screen's own branch (NULL = the first one) and the branch of the row it is bound
    // to must both be inside it (ADR 0055).
    const wanted = SECTOR_TARGETS.filter(
      (p) =>
        body.template === p.template ||
        (body[p.field] !== undefined && body[p.field] !== null) ||
        (p.template === 'education' && body.eduAllBranches === true),
    );
    if (wanted.length > 0) {
      const [own, first] = await Promise.all([
        scoped.screen.findFirst({ where: { id }, select: { branchId: true } }),
        scoped.branch.findFirst({ orderBy: FIRST_BRANCH_ORDER, select: { id: true } }),
      ]);
      for (const p of wanted) {
        const targetId = body[p.field];
        const target = targetId ? await targetBranch(scoped, p.template, targetId) : null;
        const branches = new Set([own?.branchId ?? first?.id ?? null, target?.branchId ?? null]);
        if (target && target.branchId === null) branches.add(first?.id ?? null);
        branches.delete(null);
        await assertProductAccess(d.entitlements, req, p.product, 'write');
        for (const branchId of branches) {
          await assertProductAccess(d.entitlements, req, p.product, 'write', branchId);
        }
      }
    }
    const { row, floorChanged } = await patchScreen(scoped, id, body, scope);
    // Re-bound to ANOTHER floor: close (4000) so the player reconnects and refetches.
    if (floorChanged) req.server.realtime.closeScreenForRebind(id);
    req.audit = {
      entity: 'screen',
      action: 'update',
      entityId: id,
      details: {
        fields: Object.keys(body).sort(),
        ...(body.floorId !== undefined ? { floorId: body.floorId } : {}),
      },
    };
    return presentScreen(row, d.liveness, d.clock());
  });

  // Unpair (P1.17): administrator/owner only (stricter than PATCH: it takes a TV off the wall).
  app.post('/api/screens/:id/unpair', { onRequest: guard('admin') }, async (req) => {
    const { id } = validate(req).params(idParam);
    const scoped = tenantDb(req, d.db);
    const scope = await userBranchScope(req, scoped);
    const { row, wasPaired, oldHash } = await unpairScreen(scoped, id, scope);
    if (wasPaired) {
      if (oldHash) d.known.delete(oldHash);
      // `revoked` + 4401: the player forgets its token and asks for a new code.
      req.server.realtime.closeScreen(id);
      d.liveness.drop(id);
      // A heartbeat that passed the lookup just before the write may still put the hash back into
      // `known` once; harmless (it only lowers the unknown-token throttle for this one hash).
      req.audit = { entity: 'screen', action: 'unpair', entityId: id };
    } else {
      req.audit = { skip: true }; // already unpaired: nothing changed, nothing to journal
    }
    return presentScreen(row, d.liveness, d.clock());
  });

  app.delete('/api/screens/:id', write, async (req, reply) => {
    const { id } = validate(req).params(idParam);
    const scoped = tenantDb(req, d.db);
    const own = await screenWhere(scoped, await userBranchScope(req, scoped));
    const where = { id, ...own };
    const row = await scoped.screen.findFirst({ where, select: { tokenHash: true } });
    const { count } = await scoped.screen.deleteMany({ where });
    if (count === 0) throw screenNotFound();
    // Its token is revoked: from now on guessing it is charged to the unknown-token budget again.
    if (row?.tokenHash) d.known.delete(row.tokenHash);
    // The row is gone (a reconnect fails authentication); now drop the live socket: `revoked` + 4401.
    req.server.realtime.closeScreen(id);
    d.liveness.drop(id); // revocation is already in effect: requireScreen reads the row
    req.audit = { entity: 'screen', action: 'delete', entityId: id };
    return reply.status(204).send();
  });
}
